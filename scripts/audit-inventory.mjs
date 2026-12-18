import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Source inventory only. Dynamic controls and role visibility require browser review.
const root = new URL('../', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
const source = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, s => s.replace(/[^\n]/g, ' '))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, s => s.replace(/[^\n]/g, ' '));
const attr = (tag, key) => tag.match(new RegExp('(?:^|\\s)' + key + '\\s*=\\s*(["\\\'])([\\s\\S]*?)\\1', 'i'))?.[2] ?? null;
const controls = [], screens = [];
const sectionStack = [];
for (const m of source.matchAll(/<(\/?section|button|input|select|textarea|a)\b[^>]*>/gi)) {
  const [tag, type] = m, id = attr(tag, 'id');
  if (type.toLowerCase() === '/section') { sectionStack.pop(); continue; }
  if (type.toLowerCase() === 'section') {
    sectionStack.push(id?.startsWith('screen-') ? id : null);
    if (id?.startsWith('screen-')) screens.push(id);
    continue;
  }
  const screen = sectionStack.findLast(Boolean) || 'global';
  const line = source.slice(0, m.index).split('\n').length;
  const tail = source.slice(m.index + tag.length, m.index + tag.length + 400);
  const closing = tail.match(new RegExp('^([\\s\\S]*?)</' + type + '>', 'i'));
  const label = attr(tag, 'aria-label') || attr(tag, 'title') || attr(tag, 'placeholder') ||
    (closing ? closing[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '');
  const data = [...tag.matchAll(/\s(data-[\w-]+)\s*=\s*(["'])(.*?)\2/g)].map(x => [x[1], x[3]]);
  controls.push({ screen, line, type: type.toLowerCase(), id, label, data: Object.fromEntries(data) });
}
const files = (await readdir(new URL('src/', root))).filter(f => /\.m?js$/.test(f));
const dynamic = [];
for (const file of files) {
  const content = await readFile(new URL('src/' + file, root), 'utf8');
  const refs = [...new Set([...content.matchAll(/\b(data-[\w-]+)/g)].map(m => m[1]))];
  dynamic.push({ file, dataAttributes: refs.sort(), eventListeners: (content.match(/addEventListener\s*\(/g) || []).length });
}
const output = new URL('docs/audit-20261218/', root);
await mkdir(output, { recursive: true });
await writeFile(new URL('source-inventory.json', output), JSON.stringify({ scope: 'Static HTML and source references; screen attribution is approximate. Not a browser test.', screens, controls, dynamic }, null, 2) + '\n');
console.log(JSON.stringify({ screens: screens.length, staticControls: controls.length, scriptFiles: files.length }));
