import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const base = 'https://capsule-call.com/';
const response = await fetch(base);
if (!response.ok) throw Error('Page indisponible : ' + response.status);
const html = await response.text();
const assets = [...html.matchAll(/src="(\.\/src\/(?:phase9-dashboard|capsule-v2-ui)\.js\?v=([^"]+))"/g)];
const hash = text => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const baselineHtml = execFileSync('git', ['show', 'e054914c:index.html'], {encoding:'utf8', maxBuffer: 10 * 1024 * 1024});
const withoutCacheVersions = text => text.replace(/\?v=[\w.-]+/g, '');
console.log(JSON.stringify({file:'index.html', status:response.status, matchesBaselineIgnoringCacheVersions:hash(withoutCacheVersions(html)) === hash(withoutCacheVersions(baselineHtml))}));
for (const [, path, version] of assets) {
  const file = path.split('?')[0].slice(2);
  const live = await fetch(new URL(path, base));
  const baseline = execFileSync('git', ['show', 'e054914c:' + file], {encoding:'utf8'});
  console.log(JSON.stringify({file, version, status:live.status, matchesBaseline:live.ok && hash(await live.text()) === hash(baseline)}));
}
if (assets.length !== 2) throw Error('Références attendues absentes');
