(function(root) {
  "use strict";
  const arrayKeys = new Set(["tasks","taskHistory","qualityHistory","coachingHistory","reports","meetings","trainingHistory"]);
  const objectKeys = new Set(["onboardingHistory","controlRules"]);
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function index(items) {
    const result = new Map();
    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          !["string","number"].includes(typeof item.id) || String(item.id)==="" ||
          result.has(String(item.id))) return null;
      result.set(String(item.id),item);
    }
    return result;
  }
  function build(key, base, next) {
    if (arrayKeys.has(key) && Array.isArray(base) && Array.isArray(next)) {
      const before=index(base), after=index(next);
      if (!before || !after) return null;
      // The existing merge preserves server ordering. Reordering needs the full path.
      const commonBefore=[...before.keys()].filter(id=>after.has(id));
      const commonAfter=[...after.keys()].filter(id=>before.has(id));
      if (!same(commonBefore,commonAfter)) return null;
      const p_base=[],p_next=[];
      for (const [id,item] of before) if (!after.has(id) || !same(item,after.get(id))) p_base.push(item);
      for (const [id,item] of after) if (!before.has(id) || !same(item,before.get(id))) p_next.push(item);
      return {p_base,p_next,empty:!p_base.length&&!p_next.length};
    }
    if (objectKeys.has(key) && base && next && typeof base==="object" && typeof next==="object" &&
        !Array.isArray(base) && !Array.isArray(next)) {
      const p_base={},p_next={};
      for (const k of Object.keys(base)) if (!Object.hasOwn(next,k) || !same(base[k],next[k])) p_base[k]=base[k];
      for (const k of Object.keys(next)) if (!Object.hasOwn(base,k) || !same(base[k],next[k])) p_next[k]=next[k];
      return {p_base,p_next,empty:!Object.keys(p_base).length&&!Object.keys(p_next).length};
    }
    return null;
  }
  const api={build};
  if (typeof module!=="undefined" && module.exports) module.exports=api;
  else root.ccStateDelta=api;
})(globalThis);
