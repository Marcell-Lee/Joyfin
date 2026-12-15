import { webview } from '@kit.ArkWeb';
import { http } from '@kit.NetworkKit';
import { picker } from '@kit.CoreFileKit';

const ROOT = 'https://joyfin.invalid/';
const HOME = ROOT + 'index.html';
function modelEndpoint(url: string): boolean {
  return !url.startsWith(ROOT) && /^https:\/\/[^\/?#@\s]+(?:\/[^?#]*)?\/chat\/completions\/?$/.test(url);
}

const CATALOG = 'https://joyfin.jiale888.online';
const ONLINE = ROOT + 'online/';

function remoteResource(path: string): WebResourceResponse {
  const resource = new WebResourceResponse();
  resource.setResponseIsReady(false);
  const task = http.createHttp();
  const limit = (path.startsWith('books/') ? 40 : 5) * 1024 * 1024;
  task.request(CATALOG + '/' + path, {
    method: http.RequestMethod.GET,
    expectDataType: http.HttpDataType.ARRAY_BUFFER,
    usingCache: false,
    connectTimeout: 15000,
    readTimeout: 45000,
    maxLimit: limit
  }).then((result: http.HttpResponse) => {
    if (result.responseCode !== 200 || !(result.result instanceof ArrayBuffer) || result.result.byteLength > limit) {
      throw new Error('Catalog unavailable');
    }
    resource.setResponseCode(200);
    resource.setReasonMessage('OK');
    resource.setResponseMimeType(contentType(path));
    resource.setResponseEncoding('UTF-8');
    resource.setResponseHeader([
      { headerKey: 'Cache-Control', headerValue: 'no-store' },
      { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' }
    ]);
    resource.setResponseData(result.result);
  }).catch(() => {
    resource.setResponseCode(502);
    resource.setReasonMessage('Bad Gateway');
    resource.setResponseMimeType('text/plain');
    resource.setResponseData('Catalog unavailable');
  }).finally(() => {
    resource.setResponseIsReady(true);
    task.destroy();
  });
  return resource;
}

function contentType(path: string): string {
  switch (path.slice(path.lastIndexOf('.') + 1)) {
    case 'html': return 'text/html';
    case 'js':
    case 'mjs': return 'text/javascript';
    case 'css': return 'text/css';
    case 'json': return 'application/json';
    case 'webmanifest': return 'application/manifest+json';
    case 'epub': return 'application/epub+zip';
    case 'pdf': return 'application/pdf';
    case 'wasm': return 'application/wasm';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'webp': return 'image/webp';
    case 'png': return 'image/png';
    case 'svg': return 'image/svg+xml';
    case 'ttf': return 'font/ttf';
    default: return 'application/octet-stream';
  }
}

function localFrame(url: string): boolean {
  return url.startsWith('blob:' + ROOT) || url === 'about:blank' || url === 'about:srcdoc';
}

function response(status: number, mime: string, data: ArrayBuffer): WebResourceResponse {
  const resource = new WebResourceResponse();
  resource.setResponseCode(status);
  resource.setReasonMessage(status === 200 ? 'OK' : 'Not Found');
  resource.setResponseMimeType(mime);
  resource.setResponseEncoding('UTF-8');
  resource.setResponseHeader([
    { headerKey: 'Cache-Control', headerValue: 'no-store' },
    { headerKey: 'Content-Security-Policy',
      headerValue: "connect-src 'self' blob: data: https:; object-src 'none'" }
  ]);
  resource.setResponseData(data);
  return resource;
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();

  private readResource(request: WebResourceRequest): WebResourceResponse | null {
    const url = request.getRequestUrl();
    const method = request.getRequestMethod();
    if (!request.isMainFrame()) {
      // Only fixed, read-only catalog paths are served by the native HTTP client.
      if (method === 'GET' && url.startsWith(ONLINE)) {
        const path = url.slice(ONLINE.length);
        if (path === 'api/catalog.json' || /^books\/[a-f0-9]{64}\.epub$/.test(path) ||
          /^covers\/[a-f0-9]{64}\.(jpg|jpeg|png|webp)$/.test(path)) {
          return remoteResource(path);
        }
      }
      if (localFrame(url) || url.startsWith('data:') ||
        (modelEndpoint(url) && (method === 'OPTIONS' || method === 'POST'))) {
        return null;
      }
    }
    if (url.startsWith(ROOT) && (method === 'GET' || method === 'HEAD')) {
      const path = url.slice(ROOT.length).split(/[?#]/)[0] || 'index.html';
      const context = this.getUIContext().getHostContext();
      if (context && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(path)) {
        try {
          const bytes = context.resourceManager.getRawFileContentSync('www/' + path);
          const data = method === 'HEAD' ? new ArrayBuffer(0) :
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          return response(200, contentType(path), data);
        } catch {
          // Missing local assets must not fall through to the network.
        }
      }
    }
    return response(404, 'text/plain', new ArrayBuffer(0));
  }

  private async pickDocument(result: FileSelectorResult): Promise<void> {
    let files: string[] = [];
    try {
      const context = this.getUIContext().getHostContext();
      if (context) {
        const selector = new picker.DocumentViewPicker(context);
        const options = new picker.DocumentSelectOptions();
        options.maxSelectNumber = 1;
        options.fileSuffixFilters = ['.epub', '.pdf', '.txt', '.md', '.markdown', '.docx', '.odt', '.html', '.htm', '.xhtml'];
        files = await selector.select(options);
      }
    } catch {
      // Cancellation and picker errors must both release the pending input.
    }
    result.handleFileList(files);
  }

  onBackPress(): boolean {
    if (!this.controller.accessBackward()) return false;
    this.controller.backward();
    return true;
  }

  build() {
    Column() {
      Web({ src: HOME, controller: this.controller })
        .width('100%')
        .height('100%')
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .databaseAccess(true)
        .fileAccess(false)
        .multiWindowAccess(false)
        .onOverrideUrlLoading((request: WebResourceRequest) => {
          const url = request.getRequestUrl();
          if (!request.isMainFrame()) return !localFrame(url);
          return url !== HOME && !url.startsWith(HOME + '#');
        })
        // API 18 declares a response, but defines null as pass-through at runtime.
        .onInterceptRequest((event: OnInterceptRequestEvent) => this.readResource(event.request)!)
        .onShowFileSelector((event: OnShowFileSelectorEvent) => {
          this.pickDocument(event.result);
          return true;
        })
    }.width('100%').height('100%')
  }
}
