import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { Hub } from './hub.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const HEADERS = {
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

// Nạp sẵn file tĩnh vào bộ nhớ: chỉ những file này được phục vụ, không đọc đĩa theo URL.
function loadFiles() {
  const files = new Map();
  for (const e of readdirSync(PUBLIC, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    const body = readFileSync(path);
    files.set('/' + relative(PUBLIC, path).split(sep).join('/'), {
      body,
      type: TYPES[extname(path)] ?? 'application/octet-stream',
      etag: `"${createHash('sha1').update(body).digest('base64url')}"`,
    });
  }
  // Mã bản dựng ghi vào trang, để trang đang mở biết khi server đã đổi bản
  const build = createHash('sha1').update([...files].map(([path, f]) => path + f.etag).sort().join()).digest('base64url').slice(0, 12);
  const index = files.get('/index.html');
  index.body = Buffer.from(index.body.toString().replace('%BUILD%', build));
  index.etag = `"${build}"`;
  files.set('/', index);
  return { files, build };
}

export function startServer({ port = 0, ...options } = {}) {
  const { files, build } = loadFiles();
  const hub = new Hub({ build, ...options });

  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/healthz') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    const file = files.get(path);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
      return res.writeHead(file ? 405 : 404, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }).end('Không có trang này');
    }
    if (req.headers['if-none-match'] === file.etag) return res.writeHead(304, { ...HEADERS, ETag: file.etag }).end();
    res.writeHead(200, { ...HEADERS, 'Content-Type': file.type, 'Content-Length': file.body.length, ETag: file.etag });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    hub.connect(ws);
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000);

  const stop = () => new Promise((resolve) => {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.close(1001, 'restart');
    wss.close();
    server.close(resolve);
    setTimeout(() => { for (const ws of wss.clients) ws.terminate(); server.closeAllConnections(); }, 1000).unref();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => resolve({ port: server.address().port, hub, stop }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { port, stop } = await startServer({ port: Number(process.env.PORT) || 3000 });
  console.log(`Caro đang chạy ở cổng ${port}`);
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => stop().then(() => process.exit(0)));
}
