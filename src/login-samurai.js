(function () {
  'use strict';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const sheets = {};
  let active = null, scheduled = false;
  function preload() {
    if (scheduled) return;
    scheduled = true;
    for (const key of ['fall', 'bow', 'run']) {
      const image = new Image();
      sheets[key] = image;
      image.addEventListener('error', () => { if (key === 'fall') stop(active); });
      image.src = new URL('./assets/samurai-' + key + '.png', document.baseURI).href;
    }
  }
  function stop(state) {
    if (!state || active !== state) return;
    active = null;
    cancelAnimationFrame(state.raf);
    state.root.remove();
    state.resolve?.();
  }
  function schedulePreload() {
    if (window.requestIdleCallback) window.requestIdleCallback(preload, { timeout: 1500 });
    else window.setTimeout(preload, 250);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedulePreload, { once: true });
  else schedulePreload();
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(active); });

  function start() {
    stop(active);
    if (reduced.matches) return;
    preload();
    if (sheets.fall.complete && !sheets.fall.naturalWidth) return;
    const root = document.createElement('div');
    root.className = 'cc-samurai-transition';
    root.innerHTML = '<div class="cc-samurai-scene"><div class="cc-samurai-brand" aria-hidden="true"><img src="./assets/capsule-call-emblem.png" alt=""></div><div class="cc-samurai-stage"><div class="cc-samurai-shadow"></div><canvas width="200" height="200" aria-hidden="true"></canvas><div class="cc-samurai-greeting" hidden></div></div></div><div class="cc-samurai-status" role="status" aria-live="polite">Préparation de ton espace de travail…</div>';
    document.body.append(root);
    const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
    if (!ctx) { root.remove(); return; }
    const state = { root, canvas, ctx, bubble: root.querySelector('.cc-samurai-greeting'),
      started: performance.now(), readyAt: null, intro: 1050, departureAt: null, raf: 0, lastFrame: '', resolve: null };
    active = state;
    function tick(now) {
      if (active !== state) return;
      if (reduced.matches) { stop(state); return; }
      const elapsed = now - state.started;
      // Compress the introduction if the workspace becomes ready quickly.
      const intro = state.intro;
      const t = elapsed * 1050 / intro;
      let sheet = 'bow', frame = 0, x = 0, y = 0, scale = 1, greeting = false;
      if (state.departureAt !== null && now >= state.departureAt) {
        const p = Math.min(1, (now - state.departureAt) / 1100);
        sheet = 'run';
        frame = Math.min(15, Math.floor(p * 16));
        const travel = Math.max(0, (p - .18) / .82);
        x = (window.innerWidth / 2 + 150) * Math.pow(travel, 1.15);
        y = -Math.abs(Math.sin(travel * Math.PI * 3)) * 5;
        root.style.opacity = String(1 - Math.max(0, (p - .82) / .18));
        if (p >= 1) { stop(state); return; }
      } else if (t < 500) {
        sheet = 'fall';
        frame = Math.min(15, Math.floor(t / 500 * 16));
        const fall = Math.min(1, t / 365);
        y = -(window.innerHeight / 2 + 130) * (1 - fall * fall);
        scale = .7 + .3 * fall;
      } else if (t < 900) {
        frame = Math.min(15, Math.floor((t - 500) / 400 * 16));
        greeting = t > 510;
      } else {
        const idle = (elapsed - 900 + 4200) % 4200;
        frame = idle > 3980 ? 14 : idle > 3880 ? 12 : idle > 3750 ? 14 : idle > 3100 ? 1 : 0;
        greeting = state.readyAt !== null || elapsed < 1350;
      }
      state.bubble.hidden = !greeting || !state.identified;
      canvas.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
      root.style.setProperty('--shadow-scale', String(scale));
      let image = sheets[sheet];
      if (!image.complete || !image.naturalWidth) {
        sheet = 'fall'; frame = 15; image = sheets.fall;
      }
      const key = sheet + ':' + frame;
      if (image.complete && image.naturalWidth && state.lastFrame !== key) {
        ctx.clearRect(0, 0, 200, 200);
        ctx.drawImage(image, (frame % 4) * 200, Math.floor(frame / 4) * 200, 200, 200, 0, 0, 200, 200);
        state.lastFrame = key;
      }
      state.raf = requestAnimationFrame(tick);
    }
    state.raf = requestAnimationFrame(tick);
  }
  function identify(value) {
    if (!active) return;
    const name = String(value || '').trim().split(/\s+/)[0].slice(0, 32);
    active.identified = true;
    active.bubble.textContent = name ? 'Bonjour ' + name + ' !' : 'Bonjour !';
  }
  function finish() {
    const state = active;
    if (!state) return Promise.resolve();
    if (document.hidden) { stop(state); return Promise.resolve(); }
    if (state.readyAt !== null) return state.finished;
    state.readyAt = performance.now();
    const readyElapsed = state.readyAt - state.started;
    state.intro = Math.min(1050, Math.max(540, readyElapsed + 100));
    state.departureAt = Math.max(state.started + state.intro, state.readyAt + (readyElapsed >= 950 ? 400 : 160));
    state.finished = new Promise(resolve => { state.resolve = resolve; });
    return state.finished;
  }
  window.CrmLoginCinematic = { start, identify, finish, isActive: () => Boolean(active), cancel: () => stop(active) };
})();
