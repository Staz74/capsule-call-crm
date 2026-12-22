const own = (o,k) => o !== null && typeof o === 'object' && Object.hasOwn(o,k);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
export function equalCloudValues(a,b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v,i)=>equalCloudValues(v,b[i]));
  if (object(a) && object(b)) {
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(k=>own(b,k)&&equalCloudValues(a[k],b[k]));
  }
  return false;
}
const put = (o,k,v) => {
  if (v === undefined) delete o[k];
  else Object.defineProperty(o,k,{value:clone(v),enumerable:true,writable:true,configurable:true});
};
const indexed = a => Array.isArray(a) && a.every(v=>object(v)&&v.id!==undefined&&v.id!==null) &&
  new Set(a.map(v=>String(v.id))).size===a.length;
// Conservatively defer nested removals to the original workflow.
function removesContent(base,local) {
  if (Array.isArray(base)) {
    if (!Array.isArray(local)) return true;
    const remaining=local.slice();
    return base.some(v=>{const i=remaining.findIndex(x=>equalCloudValues(v,x));if(i<0)return true;remaining.splice(i,1);return false});
  }
  if (object(base)) {
    if (!object(local)) return true;
    return Object.keys(base).some(k=>!own(local,k)||removesContent(base[k],local[k]));
  }
  return false;
}

// Each draft is rebased against the current result. Deletions and vanished
// records/fields require the original workflow and are never resurrected here.
export function planCloudReview(remote,drafts,choices={}) {
  let result=clone(remote);
  const changes=[];
  function decide(path,base,local,server,locked=false) {
    if (equalCloudValues(base,local) || equalCloudValues(local,server)) return server;
    const id=JSON.stringify(path), conflict=!equalCloudValues(base,server);
    const choice=locked?(['resolved','abandon'].includes(choices[id])?choices[id]:''):
      conflict?(['local','server'].includes(choices[id])?choices[id]:''): 'local';
    changes.push({id,path,base:clone(base),local:locked?undefined:clone(local),server:clone(server),conflict,locked,choice});
    return choice==='local'?clone(local):server;
  }
  function mergeFields(base,local,server,path) {
    const out=clone(server);
    for (const k of new Set([...Object.keys(base),...Object.keys(local)])) {
      if (equalCloudValues(base[k],local[k]) && own(base,k)===own(local,k)) continue;
      const locked=(!own(local,k)) || !own(server,k) || removesContent(base[k],local[k]);
      put(out,k,decide([...path,k],base[k],local[k],server[k],locked));
    }
    return out;
  }
  drafts.forEach((draft,i)=>{
    const base=draft.base, local=draft.payload;
    if (draft.deleted) {
      const path=[i,'suppression'], id=JSON.stringify(path);
      const choice=['resolved','abandon'].includes(choices[id])?choices[id]:'';
      changes.push({id,path,locked:true,conflict:true,choice});
      return;
    }
    if (indexed(base)&&indexed(local)&&indexed(result)) {
      const b=new Map(base.map(v=>[String(v.id),v])), l=new Map(local.map(v=>[String(v.id),v]));
      const r=new Map(result.map(v=>[String(v.id),v]));
      for (const id of new Set([...b.keys(),...l.keys()])) {
        const bv=b.get(id),lv=l.get(id),rv=r.get(id);
        if (equalCloudValues(bv,lv)) continue;
        if (!bv && lv && !rv) { decide([i,id,'nouvelle fiche'],bv,lv,rv,true); continue; }
        if (!lv || !rv) { decide([i,id,'fiche'],bv,lv,rv,true); continue; }
        if (!bv) { decide([i,id,'fiche'],bv,lv,rv,true); continue; }
        r.set(id,mergeFields(bv,lv,rv,[i,id]));
      }
      result=[...r.values()];
    } else if (object(base)&&object(local)&&object(result)) {
      result=mergeFields(base,local,result,[i]);
    } else {
      // An unstructured conflict cannot be safely merged automatically.
      result=decide([i,'ensemble'],base,local,result,removesContent(base,local)||!equalCloudValues(base,result));
    }
  });
  return {result,changes,ready:changes.every(c=>c.locked?Boolean(c.choice):!c.conflict||Boolean(c.choice))};
}
