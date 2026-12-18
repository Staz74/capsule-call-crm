import { readFile, readdir, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const files = ['index.html', ...(await readdir(new URL('src/',root))).filter(f=>/\.m?js$/.test(f)).map(f=>'src/'+f)];
const patterns = {
  interval:/\bsetInterval\s*\(/g,
  timeout:/\bsetTimeout\s*\(/g,
  fetch:/\bfetch\s*\(/g,
  realtime:/\.(?:channel|subscribe|removeChannel|unsubscribe)\s*\(/g
};
const hooks = [];
for (const file of files) {
  let source = await readFile(new URL(file,root),'utf8');
  if (file.endsWith('.html')) source = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, s=>s.replace(/[^\n]/g,' '));
  for (const [kind,pattern] of Object.entries(patterns)) {
    for (const match of source.matchAll(pattern)) hooks.push({file,kind,line:source.slice(0,match.index).split('\n').length});
  }
}
const report = {scope:'Repérage textuel uniquement. Les appels peuvent être inactifs, indirects ou commentés. Vérifier le cycle de vie à l’exécution.',hooks};
await writeFile(new URL('docs/audit-20261218/runtime-hooks.json',root),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(Object.fromEntries(Object.keys(patterns).map(k=>[k,hooks.filter(h=>h.kind===k).length]))));
