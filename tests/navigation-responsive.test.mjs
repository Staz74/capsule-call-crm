import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/capsule-v2-ui.js', import.meta.url), 'utf8');

function setup(compact, saved = '0') {
  function classes() {
    const values = new Set();
    return { contains: v => values.has(v), remove: v => values.delete(v),
      toggle(v, force) { const on = force ?? !values.has(v); on ? values.add(v) : values.delete(v); return on; } };
  }
  const button = { attrs: {}, events: {}, focus() {}, setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(k, f) { this.events[k] = f; } };
  const sidebar = { classList: classes(), prepend(node) { this.close = node; }, contains() { return false; } };
  const media = { matches: compact, addEventListener(k, f) { this[k] = f; } };
  const storage = { value: saved, getItem() { return this.value; }, setItem(k, v) { this.value = v; } };
  const document = { readyState: 'complete', body: { classList: classes() }, events: {},
    createElement() { return { events: {}, addEventListener(k, f) { this.events[k] = f; } }; },
    addEventListener(k, f) { this.events[k] = f; },
    getElementById(id) { return id === 'sidebarToggle' ? button : id === 'sidebar' ? sidebar : null; } };
  const window = { matchMedia: () => media };
  vm.runInNewContext(source, { window, document, localStorage: storage });
  return { button, sidebar, media, storage, body: document.body };
}

test('compact navigation opens the off-canvas sidebar without changing desktop preference', () => {
  const {button, sidebar, storage, body} = setup(true, '1');
  assert.equal(button.attrs['aria-expanded'], 'false');
  assert.equal(body.classList.contains('cc-nav-collapsed'), false);
  button.events.click();
  assert.equal(sidebar.classList.contains('open'), true);
  assert.equal(button.attrs['aria-expanded'], 'true');
  button.events.click();
  assert.equal(sidebar.classList.contains('open'), false);
  button.events.click(); sidebar.close.events.click();
  assert.equal(sidebar.classList.contains('open'), false);
  assert.equal(storage.value, '1');
});

test('desktop preference is restored after changing viewport', () => {
  const {button, sidebar, media, storage, body} = setup(false, '1');
  assert.equal(body.classList.contains('cc-nav-collapsed'), true);
  media.matches = true; media.change(); button.events.click();
  media.matches = false; media.change();
  assert.equal(sidebar.classList.contains('open'), false);
  assert.equal(body.classList.contains('cc-nav-collapsed'), true);
  button.events.click(); assert.equal(storage.value, '0');
});
