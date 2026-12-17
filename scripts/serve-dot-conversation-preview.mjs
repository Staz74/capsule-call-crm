// Local, read-only preview. Reuses the existing CRM preview without changing it.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = {'.js':'text/javascript', '.css':'text/css', '.png':'image/png'};
const headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};
http.createServer(async (req, res) => {
  try {
    if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405,headers); res.end(); return; }
    const url = new URL(req.url, 'http://127.0.0.1:8794');
    const pathname = decodeURIComponent(url.pathname);
    let body, type;
    if (['/src/dot-assistant.js','/src/dot-assistant.css','/src/dot-conversation-motion.js'].includes(pathname) ||
        /^\/assets\/hwang-choon\/conversation\/(jump|talk|jump-v2|expressions-v2)\/\d{2}\.png$/.test(pathname)) {
      const file = path.resolve(root, '.'+pathname);
      if (!file.startsWith(root + path.sep)) throw Error('Invalid path');
      body = await fs.readFile(file); type = types[path.extname(file)];
    } else {
      const upstream = await fetch('http://127.0.0.1:8787'+url.pathname+url.search);
      if (!upstream.ok) { res.writeHead(upstream.status,headers); res.end(); return; }
      type = upstream.headers.get('content-type') || 'application/octet-stream';
      body = Buffer.from(await upstream.arrayBuffer());
      if (pathname === '/') body = body.toString().replace('<head>', '<head><script>window.ccDotConversationPreview=true;window.ccDashboardPreviewReadOnly=true;</script>');
      if (pathname === '/scripts/local-visual-preview-fixture.js') body = body.toString().replaceAll('"8787"','"8794"');
      if (pathname === '/dot-hwang-preview.js') body = body.toString()
        .replace('location.port !== "8787"', 'location.port !== "8794"')
        .replace('id:"demo-dot-1", title:', 'id:"demo-dot-1", kind:"alert", title:')
        .replace('if (action === "inbox-list")', 'if (action === "inbox-history") return {authorized:true,threads:thread?.status === "resolved" ? [{...copy(thread),createdAt:new Date().toISOString(),unread:false}] : []}; if (action === "inbox-list")')
        .replace('thread.status="claimed";', 'thread.status="claimed"; thread.claimed_by="fixture-admin";')
        .replace('if (action === "demo-validate")', 'if (action === "inbox-validate" || action === "demo-validate")')
        .replace('return {confirmed:true,thread:copy(thread)};', 'return {confirmed:true,threadId:thread.id,thread:copy(thread)};');
    }
    res.writeHead(200,{...headers,'Content-Type':type,
      'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"});
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch { res.writeHead(503,headers); res.end('Aperçu local indisponible'); }
}).listen(8794,'127.0.0.1',()=>console.log('Aperçu Dot : http://127.0.0.1:8794/#synthesis'));
