const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(__dirname + '/../src/login-samurai.js', 'utf8');
function harness(reduced = false, broken = false) {
  let now = 0, next = 0, callbacks = new Map(), roots = [], frames = [], events = {};
  class Image {
    addEventListener(name, fn) { this[name] = fn; }
    set src(value) { this.url = value; this.complete = true; this.naturalWidth = broken ? 0 : 800; if (broken) this.error?.(); }
  }
  const document = {
    readyState: 'complete', baseURI: 'http://localhost/', hidden: false,
    addEventListener: (name, fn) => { events[name] = fn; },
    body: { append: root => roots.push(root) },
    createElement: () => {
      const bubble = { hidden: true, textContent: '' };
      const ctx = { clearRect() {}, drawImage: (...args) => frames.push([args[0].url, ...args.slice(1, 5)]) };
      const canvas = { style: {}, getContext: () => ctx };
      return { style: { setProperty() {} }, querySelector: s => s === 'canvas' ? canvas : bubble,
        remove() { this.removed = true; }, bubble, canvas };
    }
  };
  const window = { matchMedia: () => ({ matches: reduced }), requestIdleCallback: fn => fn(),
    setTimeout: fn => fn(), innerHeight: 800, innerWidth: 1200 };
  vm.runInNewContext(source, { window, document, Image, URL, performance: { now: () => now },
    requestAnimationFrame: fn => { callbacks.set(++next, fn); return next; },
    cancelAnimationFrame: id => callbacks.delete(id) });
  function advance(ms) {
    const end = now + ms;
    while (now < end) {
      now += 16;
      const pending = [...callbacks.values()]; callbacks.clear();
      pending.forEach(fn => fn(now));
    }
  }
  return { api: window.CrmLoginCinematic, roots, frames, advance, document, events };
}
(async () => {
  const h = harness();
  h.api.start(); h.api.identify('Anna Exemple'); h.advance(800);
  assert.equal(h.roots[0].bubble.textContent, 'Bonjour Anna !');
  h.advance(5000); assert.equal(h.api.isActive(), true, 'never reveal before ready');
  const done = h.api.finish(); h.advance(300);
  assert.equal(h.api.isActive(), true, 'greeting remains visible before departure');
  h.advance(1300); await done;
  assert.equal(h.api.isActive(), false); assert.equal(h.roots[0].removed, true);
  assert.ok(new Set(h.frames.map(f => f.join(','))).size >= 12, 'multiple poses drawn');
  const fast = harness(); fast.api.start(); fast.api.identify(''); const fastDone = fast.api.finish();
  fast.advance(1800); await fastDone; assert.equal(fast.api.isActive(), false);
  const normal = harness(); normal.api.start(); normal.advance(1500);
  const normalDone = normal.api.finish(); normal.advance(700);
  assert.equal(normal.api.isActive(), true, 'normal departure remains visible');
  assert.ok(normal.frames.some(f => f[0].includes('samurai-run.png')), 'normal plays the run sheet');
  normal.advance(1000); await normalDone; assert.equal(normal.api.isActive(), false);
  assert.ok(h.frames.some(f => f[0].includes('samurai-run.png')), 'slow plays the run sheet');
  const failed = harness(); failed.api.start(); const canceled = failed.api.finish();
  failed.api.cancel(); await canceled; assert.equal(failed.api.isActive(), false);
  const reduced = harness(true); reduced.api.start(); await reduced.api.finish(); assert.equal(reduced.roots.length, 0);
  const broken = harness(false, true); broken.api.start(); assert.equal(broken.api.isActive(), false);
  const hidden = harness(); hidden.api.start(); hidden.document.hidden = true; hidden.events.visibilitychange();
  assert.equal(hidden.api.isActive(), false);
  console.log('OK : attente réelle, connexion rapide, identité, poses, annulation, mouvement réduit, ressource absente et onglet masqué.');
})().catch(error => { console.error(error); process.exitCode = 1; });
