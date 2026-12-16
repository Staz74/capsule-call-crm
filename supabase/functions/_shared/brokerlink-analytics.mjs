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

// All views and drill-downs use the same cohorts. An explicit clock makes
// historical checks reproducible and keeps future appointments out of outcomes.
export function zurichClock(now=new Date()) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{
    timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",hourCycle:"h23"
  }).formatToParts(now).map(p=>[p.type,p.value]));
  return {day:`${parts.year}-${parts.month}-${parts.day}`,time:`${parts.hour}:${parts.minute}`};
}
export const METRICS = Object.freeze({
  booked:{label:"Rendez-vous pris",formula:"Rendez-vous de la cohorte sélectionnée."},
  due:{label:"Échus",formula:"Date et heure du rendez-vous dépassées, hors annulés et reports sans résultat."},
  honored:{label:"Honorés",formula:"Signé, non signé, réflexion ou non argumenté."},
  presence:{label:"Présence",formula:"Honorés / (honorés + lapins)."},
  noShow:{label:"Lapins",formula:"Statut lapin."},
  noShowRate:{label:"Taux de lapins",formula:"Lapins / (honorés + lapins)."},
  argumented:{label:"Argumentés",formula:"Les trois statuts effectués avec présentation."},
  argumentation:{label:"Argumentation",formula:"Présentations / honorés éligibles avec contact et argumentation renseignés, hors hors-cible."},
  unsigned:{label:"Non signés",formula:"Rendez-vous échus au statut non signé."},
  signed:{label:"Signatures déclarées",formula:"Statut signé, sans assimilation à une ouverture."},
  transformation:{label:"Transformation sur honorés",formula:"Signatures / honorés avec résultat exploitable, hors réflexion."},
  eligibleTransformation:{label:"Transformation sur argumentés",formula:"Signatures / argumentés éligibles avec résultat exploitable, hors réflexion."},
  offTarget:{label:"Hors cible",formula:"Raison impossible ou motif hors cible, parmi les honorés renseignés."},
  offTargetRate:{label:"Taux hors cible",formula:"Hors cible / honorés ; motifs non renseignés à interpréter avec prudence."},
  notArgumentedRate:{label:"Taux non argumenté",formula:"Non argumentés / honorés."},
  notArgumented:{label:"Non argumentés",formula:"Statut non argumenté parmi les honorés."},
  reflection:{label:"En réflexion",formula:"Statut effectué en réflexion."},
  postponed:{label:"Reportés",formula:"Statut reporté."},
  cancelled:{label:"Annulés",formula:"Statut annulé."},
  missing:{label:"Débriefs manquants",formula:"Échus non annulés et non reportés sans débrief exploitable connu."},
  coverage:{label:"Couverture des débriefs",formula:"Échus avec débrief exploitable / échus éligibles."}
});
export function appointmentFacts(row,clock=zurichClock()) {
  const s=row.status_value,f=feedbackOf(row),excluded=row.quality_refused===true;
  const date=row.appointment_date, time=String(row.appointment_time||"").slice(0,5);
  const due=typeof date==="string" && (date<clock.day || (date===clock.day && !!time && time<=clock.time));
  const honored=due&&["effectue_signe","effectue_non_signe","effectue_delai","non_argumente"].includes(s);
  const noShow=due&&s==="lapin", argumented=honored&&["effectue_signe","effectue_non_signe","effectue_delai"].includes(s);
  const offTarget=honored&&(f.raison_non_signe==="impossible"||f.motif==="hors_cible");
  const eligible=honored&&f.contact==="oui"&&["oui","non"].includes(f.argumentation)&&!offTarget&&f.impossible_precision!=="ai";
  const resultKnown=honored&&((s==="effectue_signe"&&f.resultat==="signe")||
    (["effectue_non_signe","non_argumente"].includes(s)&&f.resultat==="non_signe"));
  const dueForFeedback=due&&!["annule","deplace"].includes(s);
  // Partner feedback only requires the fields the source supplies.
  const usable= row.feedback_received!==false && !!f.contact &&
    (f.contact==="non" || (!!f.argumentation && (f.argumentation==="non" || !!f.resultat || s==="effectue_delai")));
  const feedbackKnown=typeof row.feedback_received==="boolean"||usable;
  return {excluded,due,dueForFeedback,feedbackKnown,honored,noShow,argumented,offTarget,eligible,resultKnown,usable,unsigned:honored&&s==="effectue_non_signe",
    presented:eligible&&f.argumentation==="oui",
    signed:honored&&s==="effectue_signe",notArgumented:honored&&s==="non_argumente",
    reflection:honored&&s==="effectue_delai",postponed:s==="deplace",cancelled:s==="annule"};
}
const ratio=(n,d)=>d>0?100*n/d:null;
function metricMembership(key,f) {
  switch(key) {
    case "booked":return [true,true];
    case "due":return [f.dueForFeedback,f.dueForFeedback];
    case "honored":return [f.honored,f.honored];
    case "presence":return [f.honored,f.honored||f.noShow];
    case "noShow":return [f.noShow,f.noShow];
    case "noShowRate":return [f.noShow,f.honored||f.noShow];
    case "argumented":return [f.argumented,f.argumented];
    case "argumentation":return [f.presented,f.eligible];
    case "unsigned":return [f.unsigned,f.honored];
    case "signed":return [f.signed,f.signed];
    case "transformation":return [f.resultKnown&&f.signed,f.resultKnown];
    case "eligibleTransformation":return [f.resultKnown&&f.presented&&f.signed,f.resultKnown&&f.presented];
    case "offTarget":return [f.offTarget,f.honored];
    case "offTargetRate":return [f.offTarget,f.honored];
    case "notArgumentedRate":return [f.notArgumented,f.honored];
    case "notArgumented":return [f.notArgumented,f.honored];
    case "reflection":return [f.reflection,f.honored];
    case "postponed":return [f.postponed,true];
    case "cancelled":return [f.cancelled,true];
    case "missing":return [f.dueForFeedback&&f.feedbackKnown&&!f.usable,f.dueForFeedback&&f.feedbackKnown];
    case "coverage":return [f.dueForFeedback&&f.feedbackKnown&&f.usable,f.dueForFeedback&&f.feedbackKnown];
    default:return [false,false];
  }
}
const rates=new Set(["presence","noShowRate","argumentation","transformation","eligibleTransformation","coverage","offTargetRate","notArgumentedRate"]);
export function appointmentMetrics(rows,clock=zurichClock()) {
  const result=Object.fromEntries(Object.keys(METRICS).map(k=>[k,{numerator:0,denominator:0,value:null}]));
  for(const row of rows) {
    const facts=appointmentFacts(row,clock);
    if(facts.excluded)continue;
    for(const key of Object.keys(result)) {
      const [n,d]=metricMembership(key,facts);
      if(n)result[key].numerator++;
      if(d)result[key].denominator++;
    }
  }
  for(const [key,m] of Object.entries(result))m.value=rates.has(key)?ratio(m.numerator,m.denominator):m.numerator;
  return result;
}
export function selectMetricRows(rows,key,clock=zurichClock()) {
  return rows.filter(row=>{const f=appointmentFacts(row,clock);return !f.excluded&&metricMembership(key,f)[1]&&
    (rates.has(key)||metricMembership(key,f)[0]);});
}
export function counselorKey(row) {
  return row.counselor_employee_id!=null&&row.counselor_employee_id!==""?String(row.counselor_employee_id):row.counselor_name?"external:"+row.counselor_name:"";
}
export function crossAppointments(rows,key="presence",clock=zurichClock()) {
  const callers=new Map(),counselors=new Map(),cells=new Map();
  for(const row of rows) {
    const a=String(row.caller_employee_id??""),b=counselorKey(row);
    if(!callers.has(a))callers.set(a,[]);callers.get(a).push(row);
    if(!counselors.has(b))counselors.set(b,[]);counselors.get(b).push(row);
    const id=JSON.stringify([a,b]);if(!cells.has(id))cells.set(id,[]);cells.get(id).push(row);
  }
  const summarize=list=>({count:list.length,metric:appointmentMetrics(list,clock)[key]||null,rows:list});
  return {callers:[...callers].map(([id,list])=>({id,...summarize(list)})),
    counselors:[...counselors].map(([id,list])=>({id,...summarize(list)})),
    cells:new Map([...cells].map(([id,list])=>[id,summarize(list)]))};
}
export function compareAppointmentMetrics(current,previous,key,{minDenominator=null,comparable=false}={},clock=zurichClock()) {
  const a=appointmentMetrics(current,clock)[key],b=appointmentMetrics(previous,clock)[key];
  const reliable=comparable===true&&Number.isFinite(minDenominator)&&minDenominator>0&&
    a&&b&&a.denominator>=minDenominator&&b.denominator>=minDenominator&&a.value!=null&&b.value!=null;
  return {current:a,previous:b,reliable:!!reliable,change:reliable?a.value-b.value:null};
}

// Prepared projection only. No endpoint or grants are created. Callers must supply an authorized cohort.
export function dotAppointmentProjection(rows,{clock=zurichClock(),period=null,complete=false}={}) {
  const metrics=appointmentMetrics(rows,clock);
  return {period,coverage:complete?"confirmed":"partial",asOf:clock,metrics:Object.fromEntries(Object.entries(metrics).map(([k,m])=>[k,{...m,formula:METRICS[k].formula}]))};
}
