(function(root) {
  "use strict";
  function progress(status, stages, count=5) {
    if (status==="Autonome") return count;
    let done=0;
    for(let i=0;i<count;i++) if(stages?.[i]==="completed" || (i===3 && status==="Débutant")) done++;
    // An autonomous status requires an explicit validation.
    return Math.min(done, count-1);
  }
  function latestTransition(history) {
    if(!Array.isArray(history)) return null;
    const transitions=history.filter(x=>Array.isArray(x)&&/^\d{4}-\d{2}-\d{2}$/.test(String(x[0]||"")))
      .map((x,index)=>({x,index})).sort((a,b)=>String(b.x[0]).localeCompare(String(a.x[0]))||a.index-b.index);
    for(const {x} of transitions) {
      const title=String(x[1]||""), detail=String(x[2]||"");
      if(title==="Autonomie validée par le responsable" && /statut passé à autonome/i.test(detail)) return "Autonome";
      if(/^Statut passé à (Autonome|Débutant)$/.test(title)) return title.slice("Statut passé à ".length);
      if(title==="Entrée en production" && /statut passé à débutant/i.test(detail)) return "Débutant";
    }
    return null;
  }
  function needsReview(employee,history) {
    return employee?.status==="Débutant" && latestTransition(history)==="Autonome";
  }
  const api={progress,latestTransition,needsReview};
  if(typeof module!=="undefined" && module.exports) module.exports=api;
  else root.ccEmployeeStatus=api;
})(globalThis);
