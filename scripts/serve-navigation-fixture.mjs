import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = new Map([
  ['/tests/fixtures/navigation-responsive.html', ['../tests/fixtures/navigation-responsive.html', 'text/html; charset=utf-8']],
  ['/src/capsule-v2.css', ['../src/capsule-v2.css', 'text/css; charset=utf-8']],
  ['/src/capsule-v2-ui.js', ['../src/capsule-v2-ui.js', 'text/javascript; charset=utf-8']]
]);
createServer(async (req, res) => {
  const entry = files.get(new URL(req.url, 'http://127.0.0.1').pathname);
  if (!entry) { res.writeHead(404).end(); return; }
  try { res.writeHead(200, { 'content-type': entry[1] }).end(await readFile(new URL(entry[0], import.meta.url))); }
  catch { res.writeHead(500).end(); }
}).listen(8796, '127.0.0.1');
