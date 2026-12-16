// Frame-based playback. All drawings use a 200 × 200 canvas and a common floor at y=194.
export function createHwangSprites({ root, toggle, canvas, asset }) {
  const ctx = canvas.getContext("2d");
  const cache = new Map(), counts = { walk: 8, look: 9, sit: 12 };
  let ticket = 0, raf = 0, active = "", lookX = 1, lookY = 1, lookTimer = 0, lookVersion = 0, speed = 1;
  const lookFrames = [[1,2,3],[4,0,5],[6,7,8]];
  function image(kind, index) {
    const key = kind + "/" + String(index).padStart(2, "0") + ".webp";
    if (!cache.has(key)) cache.set(key, new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { cache.delete(key); reject(new Error("Pose indisponible")); };
      img.src = asset("sprites/" + key);
    }));
    return cache.get(key);
  }
  function stop() {
    ticket++; cancelAnimationFrame(raf); clearTimeout(lookTimer);
    active = ""; canvas.hidden = true; delete root.dataset.spriteActive;
    toggle.style.removeProperty("--cc-sprite-x");
    lookX = lookY = 1;
  }
  function draw(img, flip = false) {
    ctx.clearRect(0, 0, 200, 200);
    ctx.save();
    if (flip) { ctx.translate(200, 0); ctx.scale(-1, 1); }
    ctx.drawImage(img, 0, 0, 200, 200); ctx.restore();
    canvas.hidden = false; root.dataset.spriteActive = "true";
  }
  async function frames(kind) {
    return Promise.all(Array.from({ length: counts[kind] }, (_, i) => image(kind, i)));
  }
  async function run(kind, done, distance = 0) {
    stop(); const token = ticket; active = kind;
    let poses;
    try { poses = await frames(kind); } catch { if (token === ticket) { stop(); done?.(); } return; }
    if (token !== ticket || document.hidden) return;
    let start = 0;
    function tick(time) {
      if (token !== ticket || document.hidden) return;
      if (!start) start = time;
      const elapsed = (time - start) * speed;
      if (kind === "walk") {
        // Each 30 px of travel advances one complete eight-pose stride.
        const half = Math.abs(distance) / 48 * 1000, turn = 220, total = half * 2 + turn;
        const outward = elapsed < half, turning = elapsed >= half && elapsed < half + turn;
        const fraction = outward ? elapsed / half : turning ? 1 : Math.max(0, 1 - (elapsed-half-turn)/half);
        const travel = distance * fraction;
        const returning = !outward && !turning;
        const walked = outward ? Math.abs(travel) : Math.abs(distance) + Math.abs(distance-travel);
        const pose = turning ? 0 : Math.floor(walked / 30 * 8) % 8;
        draw(poses[pose], (distance < 0) !== returning);
        toggle.style.setProperty("--cc-sprite-x", travel + "px");
        if (elapsed >= total) { stop(); done?.(); return; }
      } else if (kind === "sit") {
        const fall = 7 * 115, pause = 3200, rise = 4 * 135;
        const index = elapsed < fall ? Math.min(6, Math.floor(elapsed/115))
          : elapsed < fall + pause ? 7
          : Math.min(11, 8 + Math.floor((elapsed-fall-pause)/135));
        draw(poses[index]);
        if (elapsed >= fall + pause + rise) { stop(); done?.(); return; }
      } else if (kind === "look") {
        const sequence = [0,1,2,3,0,4,0,5,0,6,7,8,0];
        const index = Math.floor(elapsed / 155);
        if (index >= sequence.length) { stop(); done?.(); return; }
        draw(poses[sequence[index]]);
      }
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
  }
  // Move through adjacent drawn directions. The neutral zone prevents jitter.
  function look(dx, dy) {
    if (active && active !== "tracking") return;
    if (active !== "tracking") { stop(); active = "tracking"; }
    const token = ticket, version = ++lookVersion;
    const direction = v => Math.abs(v) < 18 ? 1 : v < 0 ? 0 : 2;
    const targetX = direction(dx), targetY = direction(dy);
    clearTimeout(lookTimer);
    const step = async () => {
      if (token !== ticket || version !== lookVersion) return;
      const move = (a,b) => a + Math.sign(b-a);
      lookX = move(lookX,targetX); lookY = move(lookY,targetY);
      const pose = lookX === 1 && lookY === 1 ? 0 : lookFrames[lookY][lookX];
      try {
        const img = await image("look",pose);
        if (token !== ticket || version !== lookVersion) return;
        draw(img);
      } catch { return; }
      if (lookX !== targetX || lookY !== targetY) lookTimer = setTimeout(step, 85);
    };
    void step();
  }
  async function scrub(kind, index, flip = false) {
    if (!counts[kind]) return;
    stop(); const token = ticket; active = "scrub";
    try { const img = await image(kind, Math.max(0, Math.min(counts[kind]-1,index)));
      if (token === ticket) draw(img,flip);
    } catch { if (token === ticket) stop(); }
  }
  // Preload only first poses; remaining frames load when their gesture is requested.
  for (const kind of Object.keys(counts)) void image(kind,0).catch(() => {});
  return { stop, walk: (distance,done) => run("walk",done,distance), sit: done => run("sit",done),
    lookSequence: done => run("look",done), look, scrub, counts,
    setSpeed: value => { speed = Math.max(.1, Math.min(3, Number(value) || 1)); } };
}
