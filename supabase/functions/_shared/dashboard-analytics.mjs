import { appointmentFacts, zurichClock } from "./brokerlink-analytics.mjs";
// Aggregates only. Inputs stay on the server. Definitions follow phase8-reporting.js.
const day = value => typeof value === "string" ? value.slice(0,10) : "";
const email = value => String(value?.brokerlinkEmail || value?.brokerlink_email || "").trim().toLowerCase();
const count = (value, unit, reason = null) => ({
  available: value != null, value: value ?? null, unit, ...(reason ? {reason} : {})
});
const rate = (n,d,reason = null) => ({
  available: !reason && d > 0, value: !reason && d > 0 ? 100*n/d : null,
  numerator: reason ? null : n, denominator: reason ? null : d,
  ...(reason ? {reason} : d ? {} : {reason:"Dénominateur nul."})
});

// Only one dimension can be selected. The underlying daily aggregates do not
// support a caller × counselor intersection.
export function selectDashboardScope(state, selection, access) {
  const {callerId=null,counselorId=null,source=null}=selection;
  if (source!==null && !["interne","partenaire","unknown"].includes(source)) throw new Error("invalid_source");
  if (source!==null && !access?.quality) throw new Error("quality_denied");
  for (const value of [callerId,counselorId]) {
    if (value!==null && (typeof value!=="string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)))
      throw new Error("invalid_id");
  }
  if (callerId===null && counselorId===null) return {state,selection:{callerId:null,counselorId:null,source}};
  if (!access?.people) throw new Error("people_denied");
  if (callerId && counselorId) throw new Error("intersection_unsupported");
  const id=callerId||counselorId;
  if (typeof id!=="string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error("invalid_id");
  const all=[...(state.employees||[]),...(state.archived||[])];
  const person=all.find(e=>String(e.id)===id);
  const counselor=person?.occupation==="conseiller";
  const caller=person?.occupation==="teleprospection" || /^Appointment setter/i.test(String(person?.role||""));
  if (!person || (callerId && !caller) || (counselorId && !counselor)) throw new Error("unknown_person");
  if (callerId) {
    const address=email(person);
    return {selection:{callerId,counselorId:null,source},state:{...state,
      employees:(state.employees||[]).filter(e=>String(e.id)===id),
      archived:(state.archived||[]).filter(e=>String(e.id)===id),
      daily:(state.daily||[]).filter(r=>String(r.brokerlink_email||r.email||"").toLowerCase()===address),
      reviews:(state.reviews||[]).filter(r=>String(r.employeeId??r.collaboratorId)===id)}};
  }
  return {selection:{callerId:null,counselorId,source},state};
}

export function restrictDashboardPeriod(result, selection) {
  const unavailable={available:false,value:null,reason:"Croisement indisponible pour ce périmètre."};
  if (selection.callerId) {
    result.metrics.counselorTransformation=unavailable;
    delete result.counselors;
  }
  if (selection.counselorId) {
    for (const key of Object.keys(result.metrics)) {
      if (!["counselorTransformation","debriefCoverage"].includes(key)) result.metrics[key]=unavailable;
    }
    result.coverage={};
    if (result.counselors) result.counselors=result.counselors.filter(c=>c.employeeId===selection.counselorId);
  }
  if (selection.source) {
    for (const key of Object.keys(result.metrics)) {
      if (key!=="debriefCoverage") result.metrics[key]=unavailable;
    }
    if (result.offTargetBySource) result.offTargetBySource={[selection.source]:result.offTargetBySource[selection.source]};
    delete result.counselors;
    result.coverage={};
  }
  return result;
}

export function previousPeriod(from,to) {
  const a = Date.parse(from+"T00:00:00Z"), b = Date.parse(to+"T00:00:00Z"), span = b-a+86400000;
  return {from:new Date(a-span).toISOString().slice(0,10),to:new Date(a-86400000).toISOString().slice(0,10)};
}

export function compareDashboard(current,previous) {
  const changes=Object.fromEntries(Object.entries(current.metrics).map(([key,a])=>{
    const b=previous.metrics[key];
    return [key,{available:!!a.available&&!!b?.available,
      change:a.available&&b?.available?a.value-b.value:null,
      unit:["presence","signedPerHonored","counselorTransformation","debriefCoverage","validation","qualityReviewValidation"].includes(key)
        ?"points de pourcentage":"volume"}];
  }));
  if (current.offTargetBySource && previous.offTargetBySource) {
    changes.offTargetBySource=Object.fromEntries(Object.entries(current.offTargetBySource).map(([key,a])=>{
      const b=previous.offTargetBySource[key], available=!!a.rate.available && !!b?.rate.available;
      return [key,{available,change:available?a.rate.value-b.rate.value:null,unit:"points de pourcentage"}];
    }));
  }
  return changes;
}

/** @param {any} options */
export function dashboardProjection({from,to,rows=[],internalRows=[],appointments=null,employees=[],archived=[],reviews=[],daily=[],dailyUpdatedAt=null,
  now=Date.now(),includeCounselors=false}) {
  const sync=rows.find(r=>r.row_type==="sync");
  const people=[...employees,...archived].filter(e=>!/conseill/i.test(String(e.role||"")) &&
    (!e.date || day(e.date)<=to) && (!e.archivedAt || day(e.archivedAt)>=from));
  const byId=new Map(rows.filter(r=>r.row_type==="caller").map(r=>[String(r.employee_id),r]));
  const inPeriod=reviews.filter(r=>day(r.date||r.appointmentDate)>=from && day(r.date||r.appointmentDate)<=to &&
    ["invalid","refused","rejected"].includes(String(r.status||"").toLowerCase()));
  let honored=0,signed=0,noShow=0,reported=0,cancelled=0,unknown=0,unmatchedQuality=0;
  let missingEmail=false;
  for (const e of people) {
    if (!email(e)) missingEmail=true;
    const r=byId.get(String(e.id)) || {};
    honored+=Number(r.honored||0); signed+=Number(r.signed||0); noShow+=Number(r.no_show||0);
    reported+=Number(r.reports||0); cancelled+=Number(r.cancelled||0); unknown+=Number(r.unknown_status||0);
    const refused=inPeriod.filter(x=>String(x.employeeId??x.collaboratorId??"")===String(e.id)).length;
    unmatchedQuality+=Math.max(0,refused-Number(r.feedback_summary?.qualityRefusalsExcluded||0));
  }
  const stale=!sync?.last_success_at || !Number.isFinite(Date.parse(sync.last_success_at)) ||
    now-Date.parse(sync.last_success_at)>26*3600000;
  const failed=!!(sync?.last_failure_at && Date.parse(sync.last_failure_at)>Date.parse(sync.last_success_at));
  const complete=!!sync?.covered_from && !!sync?.covered_to && sync.covered_from<=from && sync.covered_to>=to &&
    !stale && !failed && !Number(sync.unmapped_callers||0) && !cancelled && !unknown && !unmatchedQuality && !missingEmail;
  const missing="Couverture ou rapprochement des rendez-vous incomplet.";
  const reason=complete?null:missing;
  const relevant=daily.filter(r=>r.source==="brokerlink-api" && day(r.date)>=from && day(r.date)<=to);
  const emails=new Set(people.map(email).filter(Boolean)), seen=new Set(), dates=new Set();
  let invalid=false;
  for (const r of relevant) {
    const address=String(r.brokerlink_email||r.email||"").trim().toLowerCase(), date=day(r.date), key=address+"|"+date;
    if (!address || !emails.has(address) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || seen.has(key)) invalid=true;
    seen.add(key); dates.add(date);
  }
  const dailyComplete=relevant.length>0 && !!dailyUpdatedAt && Number.isFinite(Date.parse(dailyUpdatedAt)) &&
    now-Date.parse(dailyUpdatedAt)<30*60000 && !invalid && !missingEmail &&
    [...emails].every(address=>[...dates].every(date=>seen.has(address+"|"+date)));
  const sum = key => dailyComplete && relevant.every(r=>r[key]!=null && r[key]!=="" && Number.isFinite(Number(r[key])) && Number(r[key])>=0)
    ? relevant.reduce((n,r)=>n+Number(r[key]),0) : null;
  const dailyCount=key=>count(sum(key),"volume",dailyComplete?null:"Couverture des journées incomplète ou périmée.");
  const excluded=new Set(reviews.filter(r=>["invalid","refused","rejected"].includes(String(r.status||"").toLowerCase()))
    .map(r=>String(r.brokerlinkAppointmentId||"")).filter(Boolean));
  const clock=zurichClock(new Date(now));
  const facts=(appointments||[]).filter(a=>!excluded.has(String(a.id)) && day(a.date)>=from && day(a.date)<=to)
    .map(a=>({source:a.source||"unknown",motif:a.motif,reason:a.reason,feedback:a.feedback,
      ...appointmentFacts({appointment_date:a.date,appointment_time:a.time,status_value:a.status,
        feedback_received:a.received,feedback_details:{contact:a.contact,argumentation:a.argumentation,
          resultat:a.result,motif:a.motif,raison_non_signe:a.reason,impossible_precision:a.precision}},clock)}));
  const knownMotifs=new Set(["hors_cible","prix","deja_couvert","pas_interesse","refuse_ecouter","pas_le_temps","reflexion","autre"]);
  const bySource=Object.fromEntries(["interne","partenaire","unknown"].map(source=>{
    const group=facts.filter(f=>f.honored && (["interne","partenaire"].includes(f.source)?f.source:"unknown")===source);
    const known=group.filter(f=>f.reason==="impossible"||knownMotifs.has(f.motif));
    const off=known.filter(f=>f.reason==="impossible"||f.motif==="hors_cible").length;
    return [source,{total:appointments===null?null:group.length,known:appointments===null?null:known.length,coverage:group.length?known.length/group.length:null,
      rate:rate(off,known.length,appointments===null?"Source détaillée indisponible.":null)}];
  }));
  const due=facts.filter(f=>f.dueForFeedback), knownFeedback=due.filter(f=>f.feedbackKnown);
  const internalSync=internalRows.find(r=>r.row_type==="sync");
  const isCounselor=e=>e.occupation==="conseiller";
  const counselorRows=internalRows.filter(r=>r.row_type==="counselor" &&
    [...employees,...archived].some(e=>String(e.id)===String(r.employee_id)&&isCounselor(e)));
  const eligible=counselorRows.reduce((n,r)=>n+Number(r.feedback_summary?.eligibleArgumented||0),0);
  const eligibleSigned=counselorRows.reduce((n,r)=>n+Number(r.feedback_summary?.eligibleSigned||0),0);
  const counselorComplete=!!internalSync?.covered_from && internalSync.covered_from<=from && internalSync.covered_to>=to &&
    !!internalSync.last_success_at && now-Date.parse(internalSync.last_success_at)<=26*3600000 &&
    !(internalSync.last_failure_at && Date.parse(internalSync.last_failure_at)>Date.parse(internalSync.last_success_at)) &&
    internalSync.feedback_summary?.unknownSource===0 && !Number(internalSync.unmapped_counselors||0) &&
    counselorRows.every(r=>!Number(r.feedback_summary?.incompleteFeedback||0));
  const callerIds=new Set(people.map(e=>String(e.id)));
  const reviewed=reviews.filter(r=>callerIds.has(String(r.employeeId??r.collaboratorId??"")) &&
    day(r.date||r.appointmentDate)>=from && day(r.date||r.appointmentDate)<=to);
  const reviewValid=reviewed.filter(r=>r.status==="valid").length;
  const reviewRejected=reviewed.filter(r=>["invalid","refused","rejected"].includes(String(r.status||"").toLowerCase())).length;
  const counselors=includeCounselors ? counselorRows.filter(r=>r.row_type==="counselor" &&
    [...employees,...archived].some(e=>String(e.id)===String(r.employee_id) && isCounselor(e)))
    .map(r=>({employeeId:String(r.employee_id),name:String([...employees,...archived].find(e=>String(e.id)===String(r.employee_id))?.name||""),
      honored:counselorComplete?Number(r.honored||0):null,
      signed:counselorComplete?Number(r.signed||0):null,noShow:counselorComplete?Number(r.no_show||0):null,
      transformation:rate(Number(r.feedback_summary?.eligibleSigned||0),Number(r.feedback_summary?.eligibleArgumented||0),
        counselorComplete?null:"Rattachement ou débrief conseiller incomplet.")})) : undefined;
  return {period:{from,to},freshAt:sync?.last_success_at||null,dailyFreshAt:dailyUpdatedAt,
    coverage:{appointmentsComplete:complete,dailyComplete,unmappedCallers:sync?.unmapped_callers??null,
      unmappedCounselors:sync?.unmapped_counselors??null,unmatchedQuality},
    metrics:{
      booked:dailyCount("rdv_pris"), openingsLpp:dailyCount("ouvertures_lpp"), signaturesLca:dailyCount("signatures_lca"),
      calls:dailyCount("appels_passes"), answeredCalls:dailyCount("appels_repondus"),
      honored:count(complete?honored:null,"RDV",reason), signedAppointments:count(complete?signed:null,"RDV",reason),
      noShows:count(complete?noShow:null,"RDV",reason), postponed:count(complete?reported:null,"RDV",reason),
      presence:rate(honored,honored+noShow,reason), signedPerHonored:rate(signed,honored,reason),
      counselorTransformation:rate(eligibleSigned,eligible,counselorComplete?null:"Rattachement ou débrief conseiller incomplet."),
      debriefCoverage:rate(knownFeedback.filter(f=>f.usable).length,knownFeedback.length,appointments===null?"Source détaillée indisponible.":null),
      qualityReviewValidation:rate(reviewValid,reviewValid+reviewRejected,reviewValid+reviewRejected?null:"Contrôles qualité absents."),
      validation:rate(0,0,"Compteurs internes validés et refusés indisponibles."),
      attendance:rate(0,0,"Planning et pointages non vérifiés dans cette projection."),
      signatureDate:count(null,"signatures","Date de signature distincte absente de la source disponible.")
    },
    offTargetBySource:bySource,...(counselors?{counselors}:{}),
    definitions:{booked:"RDV pris, agrégats quotidiens Brokerlink",signedAppointments:"Statut signé, date du RDV",
      signedPerHonored:"RDV au statut signé / RDV honorés, date du RDV",
      openingsLpp:"Ouvertures LPP quotidiennes, distinctes des statuts de RDV",
      validation:"Validés / (validés + refusés), compteurs internes requis",
      qualityReviewValidation:"Contrôles qualité valides / (valides + refusés), distincts de la validation interne"}};
}
