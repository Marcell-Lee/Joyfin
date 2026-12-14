import { app, BrowserWindow, dialog, session } from 'electron';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { configureDesktop, isLocal, origin, port, privateServer } from './runtime.mjs';

let reader;
let server;

async function start() {
  configureDesktop(app.getPath('userData'));
  const { handleRequest } = await import('./server.mjs');
  const token = randomBytes(32).toString('hex');
  server = privateServer(handleRequest, token);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');

  const browser = session.defaultSession;
  await browser.setProxy({ mode: 'direct' });
  browser.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  browser.setPermissionCheckHandler(() => false);
  browser.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, respond) => {
    if (!isLocal(url)) return respond({ cancel: true });
    requestHeaders['X-Joyfin-Session'] = token;
    respond({ requestHeaders });
  });
  reader = new BrowserWindow({
    width: 1260, height: 860, minWidth: 390, minHeight: 540,
    title: '鱼悦读 · Joyfin', autoHideMenuBar: true,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, devTools: false },
  });
  reader.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  reader.webContents.on('will-navigate', (event, url) => {
    if (!isLocal(url)) event.preventDefault();
  });
  await reader.loadURL(origin + '/');
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (reader?.isMinimized()) reader.restore();
    reader?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => server?.close());
  app.whenReady().then(start).catch(error => {
    console.error(error);
    dialog.showErrorBox('无法打开鱼悦读', error.code === 'EADDRINUSE'
      ? '本机端口 ' + port + ' 被占用。请关闭占用该端口的程序，然后重试。'
      : '无法启动本机阅读服务，请检查应用文件与本机数据目录的权限。');
    app.quit();
  });
} else app.quit();
