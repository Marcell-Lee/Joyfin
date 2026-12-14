import { webview } from '@kit.ArkWeb';
import { picker } from '@kit.CoreFileKit';

const ROOT = 'https://joyfin.invalid/';
const HOME = ROOT + 'index.html';
const COMPLETIONS = 'https://api.deepseek.com/chat/completions';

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
      headerValue: "connect-src 'self' blob: data: https://api.deepseek.com/chat/completions; object-src 'none'" }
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
      // The document renderer creates in-memory frames and images. Only the
      // personal model's CORS preflight and POST may leave the application.
      if (localFrame(url) || url.startsWith('data:') ||
        (url === COMPLETIONS && (method === 'OPTIONS' || method === 'POST'))) {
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
        options.fileSuffixFilters = ['.epub', '.pdf', '.txt', '.md', '.markdown', '.docx'];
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
