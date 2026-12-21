(function(){
 "use strict";
 const reduced=matchMedia("(prefers-reduced-motion: reduce)");
 let enabled=true, stack, pending=[], visible=[], serial=0;
 const motion=()=>enabled&&!reduced.matches;
 document.addEventListener("close",()=>{if(stack&&stack.parentElement!==document.body){document.body.append(stack);for(const id of ["polite","urgent"]){const r=document.getElementById("cc-feedback-"+id);if(r)document.body.append(r)}}},true);
 function setup(){
  if(stack)return;
  stack=document.createElement("section");stack.className="cc-feedback-stack";stack.setAttribute("aria-label","Notifications");document.body.append(stack);
  for(const [id,live] of [["polite","polite"],["urgent","assertive"]]){
   const region=document.createElement("div");region.className="cc-sr-only";region.id="cc-feedback-"+id;region.setAttribute("aria-live",live);region.setAttribute("aria-atomic","true");document.body.append(region);
  }
 }
 function announce(message,type){const region=document.getElementById("cc-feedback-"+(type==="error"?"urgent":"polite"));if(region)region.textContent=message}
 function remove(item){
  clearTimeout(item.timer);item.node?.remove();visible=visible.filter(x=>x!==item);pump();
 }
 function schedule(item){clearTimeout(item.timer);if(item.type!=="error")item.timer=setTimeout(()=>remove(item),4500)}
 function pump(){
  while(visible.length<3&&pending.length){
   const item=pending.shift(),node=document.createElement("div");item.node=node;node.className="cc-feedback cc-feedback--"+item.type;
   const icon=document.createElement("span");icon.className="cc-feedback-icon";icon.textContent=item.type==="error"?"!":item.type==="success"?"✓":"i";icon.setAttribute("aria-hidden","true");
   const text=document.createElement("span");text.className="cc-feedback-text";text.textContent=item.message+(item.count>1?" · "+item.count:"");
   const close=document.createElement("button");close.type="button";close.textContent="×";close.setAttribute("aria-label","Fermer la notification");close.onclick=()=>remove(item);
   node.append(icon,text,close);stack.append(node);visible.push(item);announce(item.message,item.type);
   node.addEventListener("focusin",()=>clearTimeout(item.timer));node.addEventListener("focusout",()=>schedule(item));
   node.addEventListener("mouseenter",()=>clearTimeout(item.timer));node.addEventListener("mouseleave",()=>schedule(item));
   schedule(item);
   if(motion()&&node.animate)node.animate([{opacity:0,transform:"translateY(-8px)"},{opacity:1,transform:"translateY(0)"}],{duration:190,easing:"ease-out"});
  }
 }
 function notify(message,{type}={}){
  if(!type){const text=String(message||"");type=/(échec|erreur|impossible|n[’\x27]a pas pu|n[’\x27]a pas abouti|refusé|non autorisé)/i.test(text)?"error":/(enregistré|synchronisé|créé|attribué|validé|connecté)[.! ]*$/i.test(text)?"success":"info"}
  if(!message)return;setup();
  const host=document.querySelector("dialog[open]")||document.body;
  if(stack.parentElement!==host){host.append(stack);for(const id of ["polite","urgent"]){const r=document.getElementById("cc-feedback-"+id);if(r)host.append(r)}}if(!["info","success","error"].includes(type))type="info";
  const existing=[...visible,...pending].find(x=>x.message===String(message)&&x.type===type);
  if(existing){existing.count++;if(existing.node){existing.node.querySelector(".cc-feedback-text").textContent=existing.message+" · "+existing.count;clearTimeout(existing.timer);schedule(existing)}return existing.id}
  const item={id:++serial,message:String(message),type,count:1};
  if(type==="error"&&visible.length>=3){const old=visible.find(x=>x.type!=="error");if(old){clearTimeout(old.timer);old.node.remove();visible=visible.filter(x=>x!==old)}}
  if(type==="error")pending.unshift(item);else pending.push(item);pump();return item.id;
 }
 function parseNumber(text){
  const m=String(text).trim().match(/^([\d\u00a0\u202f ]+(?:[,.]\d+)?)(\s*%)?$/);if(!m)return null;
  const raw=m[1].replace(/[\s\u00a0\u202f]/g,""),decimal=raw.match(/[,.](\d+)$/),digits=decimal?decimal[1].length:0;
  const value=Number(raw.replace(",","."));return Number.isFinite(value)&&digits<=3?{value,digits,unit:m[2]||""}:null;
 }
 const active=new WeakMap();
 function roll(element,fromText,toText){
  const from=parseNumber(fromText),to=parseNumber(toText);active.get(element)?.cancel();
  if(!motion()||!from||!to||from.unit.trim()!==to.unit.trim()||from.digits!==to.digits||from.value===to.value)return false;
  const ghost=document.createElement("span");ghost.className="cc-number-ghost";ghost.setAttribute("aria-hidden","true");
  const color=getComputedStyle(element).color;element.style.position="relative";element.append(ghost);ghost.style.color=color;
  element.classList.add("cc-number-rolling");let frame=0,stopped=false,start;
  const format=new Intl.NumberFormat("fr-FR",{minimumFractionDigits:to.digits,maximumFractionDigits:to.digits});
  const cleanup=()=>{if(stopped)return;stopped=true;cancelAnimationFrame(frame);ghost.remove();element.classList.remove("cc-number-rolling");active.delete(element)};
  active.set(element,{cancel:cleanup});
  const tick=t=>{if(!element.isConnected||!motion())return cleanup();if(start===undefined)start=t;const p=Math.min(1,(t-start)/380),e=1-Math.pow(1-p,3);ghost.textContent=format.format(from.value+(to.value-from.value)*e)+to.unit;if(p<1)frame=requestAnimationFrame(tick);else cleanup()};
  frame=requestAnimationFrame(tick);return true;
 }
 function shake(field){
  if(!field||!motion()||!field.animate)return;
  field.getAnimations().filter(a=>a.id==="cc-field-shake").forEach(a=>a.cancel());
  const a=field.animate([{transform:"translateX(0)"},{transform:"translateX(-4px)"},{transform:"translateX(4px)"},{transform:"translateX(0)"}],{duration:210,easing:"ease-in-out"});a.id="cc-field-shake";
 }
 window.ccFeedback={notify,roll,shake,parseNumber,motion};
})();
