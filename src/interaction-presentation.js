(function(){
 "use strict";
 const values=new WeakMap(), animations=new WeakMap(), snapshots=new WeakMap();
 function scan(){
  document.querySelectorAll("#ccPhase9Dashboard .p9-kpi").forEach(card=>{
   const label=card.querySelector(".p9-kpi-label")?.textContent?.trim(), value=card.querySelector(".p9-kpi-value");
   if(!label||!value||!/(présence|signatures|rendez-vous|^rdv|transformation)/i.test(label))return;
   const text=[...value.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim();
   if(!text)return;
   const root=card.closest("#ccPhase9Dashboard"), scope=window.crmCurrentProfile?.()?.id || null;
   let snapshot=snapshots.get(root);if(!snapshot||snapshot.scope!==scope){snapshot={scope,labels:new Map()};snapshots.set(root,snapshot)}
   const before=values.get(value)||(scope?snapshot.labels.get(label):null);values.set(value,text);snapshot.labels.set(label,text);
   if(before&&before!==text)window.ccFeedback?.roll(value,before,text);
  });
  document.querySelectorAll(".quality-modal h4").forEach(h=>{
   if(!["Points positifs","Corrections apportées","Actions de suivi"].includes(h.textContent.trim()))return;
   const note=h.nextElementSibling;if(!note?.classList.contains("quality-modal-note"))return;
   const details=document.createElement("details");details.className="cc-quality-details";
   const summary=document.createElement("summary");summary.textContent=h.textContent;
   const body=document.createElement("div");body.className="cc-accordion-body";
   details.append(summary);h.replaceWith(details);body.append(note);details.append(body);
  });
 }
 let scheduled=false;
 const queue=()=>{if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;scan()})};
 const relevant=".p9-kpi,.quality-modal,#ccPhase9Dashboard";
 const touches=node=>node.nodeType===1&&(node.matches(relevant)||!!node.querySelector(relevant));
 document.addEventListener("DOMContentLoaded",()=>{
  new MutationObserver(records=>{
   if(records.some(r=>{
    const el=r.target.nodeType===1?r.target:r.target.parentElement;
    if(el?.closest(".cc-number-ghost,.cc-feedback-stack,.cc-quality-details"))return false;
    return !!el?.closest(relevant)||[...r.addedNodes].some(touches);
   }))queue();
  }).observe(document.body,{subtree:true,childList:true,characterData:true});
  queue();
  document.addEventListener("invalid",e=>{if(e.target.matches("input,select,textarea"))window.ccFeedback?.shake(e.target)},true);
  document.addEventListener("click",e=>{
   const summary=e.target.closest?.(".cc-quality-details > summary");
   if(!summary||!window.ccFeedback?.motion())return;
   const details=summary.parentElement,body=details.querySelector(".cc-accordion-body");
   if(!body?.animate)return;
   e.preventDefault();
   const current=animations.get(details),opening=current?!current.open:!details.open;
   const height=details.open?body.getBoundingClientRect().height:0;
   current?.animation.cancel();details.open=true;
   const animation=body.animate([{height:height+"px",opacity:height?1:0,overflow:"hidden"},{height:(opening?body.scrollHeight:0)+"px",opacity:opening?1:0,overflow:"hidden"}],{duration:210,easing:"ease-out"});
   const entry={animation,open:opening};animations.set(details,entry);
   animation.onfinish=()=>{if(animations.get(details)!==entry)return;details.open=opening;animations.delete(details)};
  });
 });
})();
