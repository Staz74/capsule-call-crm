// The mascot and the bubble have independent geometry. Coordinates are CSS pixels.
export function dotBubbleLayout(anchor, viewport, desired = { width: 390, height: 480 }, allowJump = true) {
  const margin = 10, gap = 10;
  const left = viewport.left + margin, top = viewport.top + margin;
  const right = viewport.left + viewport.width - margin, bottom = viewport.top + viewport.height - margin;
  const width = Math.min(desired.width, right - left), height = Math.min(desired.height, bottom - top);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), n));
  const center = anchor.left + anchor.width / 2;
  const centered = w => clamp(center - w / 2, left, right - w);
  const result = (side, x, y, w, h, jump = null) => ({
    side, x, y, width:w, maxHeight:h, jump,
    tailX:clamp(center - x, 18, w - 18),
    tailY:clamp(anchor.top + anchor.height / 2 - y, 18, h - 18)
  });
  const above = anchor.top - gap - top, below = bottom - anchor.bottom - gap;
  if (above >= height) return result("above", centered(width), anchor.top - gap - height, width, height);
  const targetY = top + height + gap;
  if (allowJump && targetY > anchor.top && targetY + anchor.height <= bottom) {
    const moved = { ...anchor, top:targetY, bottom:targetY + anchor.height };
    return { ...result("above", centered(width), top, width, height, { x:anchor.left, y:targetY }),
      tailY:clamp(moved.top - top, 18, height - 18) };
  }
  const roomLeft = anchor.left - gap - left, roomRight = right - anchor.right - gap;
  const sideRoom = Math.max(roomLeft, roomRight);
  if (sideRoom >= Math.min(width, 280)) {
    const w = Math.min(width, sideRoom), side = roomLeft >= roomRight ? "left" : "right";
    return result(side, side === "left" ? anchor.left-gap-w : anchor.right+gap,
      clamp(anchor.top + anchor.height/2 - height/2, top, bottom-height), w, height);
  }
  if (below >= height) return result("below", centered(width), anchor.bottom + gap, width, height);
  // On a small screen or with the keyboard open, scroll within the available side.
  if (above >= below && above > 0) return result("above", centered(width), top, width, Math.min(height, above));
  if (below > 0) return result("below", centered(width), anchor.bottom + gap, width, Math.min(height, below));
  return null;
}

export function createDotConversationMotion({ character, root, asset, reducedMotion }) {
  const cache = new Map();
  let generation = 0;
  const url = (kind, n) => {
    const frame = String(n).padStart(2,"0");
    // The original CRM drawings retain Dot's expression and proportions.
    return kind === "talk" ? asset("sprites/look/" + frame + ".webp") : asset("conversation/jump-v2/" + frame + ".png");
  };
  const load = (kind, n) => {
    const key = kind + n;
    if (!cache.has(key)) cache.set(key, new Promise((resolve, reject) => {
      const img = new Image(); let fallback = false;
      img.onload = () => resolve(img);
      img.onerror = () => {
        if (kind === "talk" && !fallback) {
          fallback = true; img.src = asset("conversation/expressions-v2/" + String(n).padStart(2,"0") + ".png"); return;
        }
        cache.delete(key); reject(Error("Pose indisponible"));
      };
      img.src = url(kind,n);
    }));
    return cache.get(key);
  };
  const cancel = () => { generation++; delete root.dataset.conversationMotion; };
  async function preload() {
    await Promise.all(Array.from({length:4},(_,i) => load("talk",i).catch(() => null)));
    await Promise.all(Array.from({length:16},(_,i) => load("jump",i).catch(() => null)));
  }
  async function sequence(kind, indices, duration, onProgress = () => {}) {
    const token = ++generation;
    if (reducedMotion.matches) {
      try { const img = await load("talk",2); if (token === generation) { character.src = img.src; root.dataset.conversationMotion = "still"; } } catch {}
      return token === generation;
    }
    let images;
    try { images = await Promise.all(indices.map(i => load(kind,i))); } catch { return false; }
    if (token !== generation) return false;
    root.dataset.conversationMotion = kind;
    return new Promise(resolve => {
      let start;
      function tick(time) {
        if (token !== generation) { resolve(false); return; }
        if (start === undefined) start = time;
        const t = Math.min(1, (time-start)/duration);
        const index = Math.min(images.length-1, Math.floor(t*images.length));
        if (character.src !== images[index].src) character.src = images[index].src;
        onProgress(t);
        if (t < 1) requestAnimationFrame(tick); else resolve(true);
      }
      requestAnimationFrame(tick);
    });
  }
  async function enter(jump, move) {
    if (jump && !reducedMotion.matches) {
      // Anticipation and landing hold the feet at the endpoints.
      const ok = await sequence("jump",Array.from({length:16},(_,i)=>i),780,t => {
        const flight = Math.max(0,Math.min(1,(t-.25)/.5));
        const eased = flight*flight*(3-2*flight);
        move(eased, Math.sin(Math.PI*flight) * Math.min(28, Math.abs(jump.y)*.2));
      });
      if (!ok) return false;
    } else if (jump) move(1,0);
    if (!jump) {
      const ok = await sequence("talk",[0,0,1,2],480);
      if (!ok) return false;
    }
    try { const img = await load("talk",2); character.src = img.src; } catch { return false; }
    root.dataset.conversationMotion = "conversation"; return true;
  }
  async function idle() {
    if (reducedMotion.matches) return;
    await sequence("talk",[2,3,3,2],650);
    if (root.dataset.conversationMotion === "talk") root.dataset.conversationMotion = "conversation";
  }
  async function exit() {
    if (reducedMotion.matches) { cancel(); return true; }
    return sequence("talk",[2,1,0],350);
  }
  return { preload, enter, idle, exit, cancel };
}
