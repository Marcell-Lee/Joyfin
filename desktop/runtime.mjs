import { createServer } from 'node:http';
import { join } from 'node:path';

// Keep the origin stable across upgrades for IndexedDB (chat) and display preferences.
export const port = 12439;
export const origin = 'http://127.0.0.1:' + port;

export function configureDesktop(userData, env = process.env) {
  for (const key of Object.keys(env)) {
    if (/^EASY2READ_/i.test(key)) delete env[key];
  }
  env.EASY2READ_DATA_DIR = join(userData, 'data');
  env.EASY2READ_LOG_DIR = join(userData, 'logs');
}

export function privateServer(handleRequest, token) {
  return createServer((req, res) => {
    if (!token || req.headers['x-joyfin-session'] !== token) {
      res.writeHead(403);
      return res.end();
    }
    delete req.headers['x-joyfin-session'];
    return handleRequest(req, res, port);
  });
}

export function isLocal(url) {
  const target = URL.parse(url);
  return target?.protocol === 'http:' && target.origin === origin && !target.username && !target.password;
}
