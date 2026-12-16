(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccRecruitmentHandoff=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  function prepare(candidate,legacyCandidates,now=Date.now()){
    if(!candidate||candidate.status!=="retained")return null;
    const current=Array.isArray(legacyCandidates)?legacyCandidates:[];
    const sourceId=String(candidate.id);
    const already=current.find(item=>String(item.sourceCandidateId||"")===sourceId);
    const nextId=Math.max(Number(now)||Date.now(),current.reduce((max,item)=>Math.max(max,Number(item.id)||0),0)+1);
    const legacyId=Number(candidate.legacy_candidate_id)||Number(already?.id)||nextId;
    if(already){
      const occupation=globalThis.ccOccupationalTrack?.valid(candidate.occupation)||null;
      if(!already.occupation&&occupation){
        const updated={...already,occupation};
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
  async function transfer({candidate,legacyCandidates,persistCandidates,saveLink,now=Date.now()}){
    const prepared=prepare(candidate,legacyCandidates,now);
    if(!prepared)return null;
    if(typeof persistCandidates!=="function"||typeof saveLink!=="function")throw new TypeError("Handoff requires persistence and link callbacks.");
    if(prepared.created||prepared.updated)await persistCandidates(prepared.candidates);
    await saveLink(prepared.legacyId);
    return prepared;
  }
  return {prepare,transfer};
});
