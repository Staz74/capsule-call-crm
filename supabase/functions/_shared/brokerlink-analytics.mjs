// Shared, read-only appointment analysis. Never infer openings from a signature.
export const STATUS = Object.freeze({
  effectue_signe: "Signé", effectue_non_signe: "Non signé",
  effectue_delai: "En réflexion", non_argumente: "Non argumenté",
  lapin: "Lapin", deplace: "Reporté", pending: "En attente", annule: "Annulé"
});
export const LABELS = Object.freeze({
  oui:"Oui", non:"Non", signe:"Signé", non_signe:"Non signé",
  indisponible:"Indisponible", refus:"Refus", autre:"Autre",
  impossible:"Hors cible", delai:"En réflexion", prix:"Prix",
  deja_couvert:"Déjà couvert", pas_interesse:"Pas intéressé", hors_cible:"Hors cible",
  refuse_ecouter:"Refuse d’écouter", pas_le_temps:"Pas le temps", reflexion:"Réflexion",
  engaged:"Engagé", ai:"Assurance invalidité", sick:"Maladie", poursuite:"Poursuite",
  leaving:"Départ étranger", client:"Client", conseiller:"Conseiller",
  interne:"Interne", partenaire:"Partenaire"
});
export function feedbackOf(row) {
  if (row.feedback_details && typeof row.feedback_details === "object") return row.feedback_details;
  return {contact:row.feedback_contact,argumentation:row.feedback_argumentation,
    argumentation_non_raison:row.feedback_argumentation_reason,resultat:row.feedback_result,
    raison_non_signe:row.feedback_non_signature_reason,submitted_at:row.feedback_submitted_at};
}
export function analyzeAppointments(rows) {
  const count={total:0,treated:0,honored:0,noShow:0,argumented:0,notArgumented:0,
    signed:0,unsigned:0,reflection:0,postponed:0,cancelled:0,pending:0,
    unknown:0,qualityRefused:0,feedback:0,feedbackUnknown:0,eligible:0,eligibleArgumented:0,eligibleSigned:0};
  const motifs=new Map(), reasons=new Map(), nonSignatures=new Map(), precisions=new Map(), moves=new Map();
  const add=(map,key)=>{if(key)map.set(key,(map.get(key)||0)+1);};
  for(const row of rows) {
    count.total++;
    const f=feedbackOf(row), s=row.status_value;
    if(row.feedback_received===true)count.feedback++;
    if(row.feedback_received==null)count.feedbackUnknown++;
    if(row.quality_refused===true){count.qualityRefused++;continue;}
    if(["effectue_signe","effectue_non_signe","effectue_delai","non_argumente"].includes(s)){count.honored++;count.treated++;}
    else if(s==="lapin"){count.noShow++;count.treated++;}
    else if(s==="deplace")count.postponed++;
    else if(s==="annule")count.cancelled++;
    else if(s==="pending")count.pending++;
    else count.unknown++;
    if(s==="effectue_signe")count.signed++;
    if(s==="effectue_non_signe")count.unsigned++;
    if(s==="effectue_delai")count.reflection++;
    if(f.argumentation==="oui")count.argumented++;
    if(f.argumentation==="non")count.notArgumented++;
    // Explicitly exclude incomplete, out-of-target and unconfirmed cases.
    const eligible=["effectue_signe","effectue_non_signe","effectue_delai","non_argumente"].includes(s)
      && f.contact==="oui" && ["oui","non"].includes(f.argumentation)
      && f.raison_non_signe!=="impossible" && f.motif!=="hors_cible" && f.impossible_precision!=="ai";
    if(eligible){count.eligible++;if(f.argumentation==="oui"){count.eligibleArgumented++;if(s==="effectue_signe")count.eligibleSigned++;}}
    add(motifs,f.motif);add(reasons,f.argumentation_non_raison);add(nonSignatures,f.raison_non_signe);add(precisions,f.impossible_precision);add(moves,f.deplace_par);
  }
  const ratio=(a,b)=>b>0?100*a/b:null;
  return {count, rates:{presence:ratio(count.honored,count.honored+count.noShow),
    argumentation:ratio(count.eligibleArgumented,count.eligible),
    transformation:ratio(count.eligibleSigned,count.eligibleArgumented),
    coverage:count.feedbackUnknown?null:ratio(count.feedback,count.total)},
    distributions:{motif:motifs,argumentation_non_raison:reasons,raison_non_signe:nonSignatures,impossible_precision:precisions,deplace_par:moves}};
}
export function filterAppointments(rows, filters={}) {
  const needle=String(filters.search||"").trim().toLocaleLowerCase("fr");
  return rows.filter(row=>{
    if(filters.excludeQuality&&row.quality_refused)return false;
    const f=feedbackOf(row);
    for(const key of ["caller_employee_id","counselor_employee_id","campaign","status_value"])
      if(filters[key]&&String(row[key]??"")!==String(filters[key]))return false;
    for(const key of ["contact","argumentation","resultat","motif","raison_non_signe","impossible_precision","argumentation_non_raison","deplace_par","source"])
      if(filters[key]&&String(f[key]??"")!==String(filters[key]))return false;
    if(filters.feedback==="yes"&&row.feedback_received!==true)return false;
    if(filters.feedback==="no"&&row.feedback_received!==false)return false;
    if(filters.feedback==="unknown"&&row.feedback_received!=null)return false;
    return !needle||[row.campaign,row.counselor_name,row.caller_employee_id,row.counselor_employee_id,
      STATUS[row.status_value],...Object.values(f).map(v=>LABELS[v]||v)]
      .some(v=>String(v??"").toLocaleLowerCase("fr").includes(needle));
  });
}
