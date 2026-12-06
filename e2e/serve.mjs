// Tiny static server for the e2e harness pages.
//   /web/...  -> the repo's web/ folder (the real components)
//   /...      -> e2e/harness/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const roots = [
  ['/web/', path.join(here, '..', 'web')],
  ['/', path.join(here, 'harness')],
];
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

// Starts the server; resolves with the http.Server once it is listening.
export function start(port = Number(process.env.PORT) || 4173) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function handler(req, res) {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const [prefix, root] = roots.find(([p]) => url.startsWith(p));
  const file = path.resolve(root, url.slice(prefix.length));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' }).end(data);
  });
}

// `node serve.mjs` serves until stopped (handy for looking at a harness page).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await start();
  console.log(`serving on http://127.0.0.1:${server.address().port}/`);
}
