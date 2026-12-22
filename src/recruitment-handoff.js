(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccRecruitmentHandoff=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  function prepare(candidate,legacyCandidates,now=Date.now(),archivedCandidates=[]){
    if(!candidate||candidate.status!=="retained")return null;
    const current=Array.isArray(legacyCandidates)?legacyCandidates:[];
    const sourceId=String(candidate.id);
    const archived=Array.isArray(archivedCandidates)?archivedCandidates:[];
    if(archived.some(item=>String(item.sourceCandidateId||"")===sourceId ||
      (candidate.legacy_candidate_id!=null&&String(item.id)===String(candidate.legacy_candidate_id))))
      throw new Error("Ce candidat est archivé. Vérifie sa fiche avant tout nouveau transfert.");
    const bySource=current.find(item=>String(item.sourceCandidateId||"")===sourceId);
    const byLink=candidate.legacy_candidate_id==null?null:current.find(item=>String(item.id)===String(candidate.legacy_candidate_id));
    if(candidate.legacy_candidate_id!=null&&!byLink&&!bySource)
      throw new Error("La fiche liée est introuvable. Vérifie le transfert existant.");
    if((bySource&&candidate.legacy_candidate_id!=null&&String(bySource.id)!==String(candidate.legacy_candidate_id)) ||
      (byLink&&byLink.sourceCandidateId&&String(byLink.sourceCandidateId)!==sourceId))
      throw new Error("Le lien du candidat est en conflit. Vérifie les fiches existantes.");
    const already=bySource||byLink;
    const nextId=Math.max(Number(now)||Date.now(),[...current,...archived].reduce((max,item)=>Math.max(max,Number(item.id)||0),0)+1);
    const legacyId=Number(already?.id)||nextId;
    if(already){
      const occupation=globalThis.ccOccupationalTrack?.valid(candidate.occupation)||null;
      if(already.occupation && already.occupation!==occupation)
        throw new Error("Le métier du candidat est en conflit. Vérifie les fiches avant le transfert.");
      if((!already.occupation&&occupation)||!already.sourceCandidateId){
        const updated={...already,sourceCandidateId:sourceId,...(!already.occupation&&occupation?{occupation}:{})};
        return {legacyId,candidates:current.map(x=>x===already?updated:x),created:false,updated:true,candidate:updated};
      }
      return {legacyId,candidates:current,created:false,candidate:already};
    }
    const name=[candidate.last_name,candidate.first_name].filter(Boolean).join(" ").trim();
    const row={
      id:legacyId,sourceCandidateId:candidate.id,name,lastName:candidate.last_name,firstName:candidate.first_name,
      email:candidate.email||"",phone:candidate.phone||"",whatsapp:"",
      plannedDate:new Date(now).toISOString().slice(0,10),discordJoined:"Non renseigné",manager:"À attribuer",
      initials:name.split(/\s+/).map(value=>value[0]).join("").slice(0,2).toUpperCase(),
      color:"#40383A",status:"En attente",notes:candidate.notes||"",
      occupation:globalThis.ccOccupationalTrack?.valid(candidate.occupation)||null,role:candidate.job_title||"",createdAt:new Date(now).toISOString()
    };
    return {legacyId,candidates:[row,...current],created:true,candidate:row};
  }
  async function transfer({candidate,legacyCandidates,archivedCandidates,persistCandidates,saveLink,now=Date.now()}){
    const prepared=prepare(candidate,legacyCandidates,now,archivedCandidates);
    if(!prepared)return null;
    if(typeof persistCandidates!=="function"||typeof saveLink!=="function")throw new TypeError("Handoff requires persistence and link callbacks.");
    if(prepared.created||prepared.updated)await persistCandidates(prepared.candidates);
    await saveLink(prepared.legacyId);
    return prepared;
  }
  return {prepare,transfer};
});
