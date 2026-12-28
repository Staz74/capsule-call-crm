import { calculateTeleprospecting, isTeleprospector, teleprospectingDailyRows, readTeleprospectingRows, TELEPROSPECTING_PAY_FROM } from "../_shared/teleprospecting-payroll.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";
import { autonomousRanks as ranks, rankFor, dailyProductionAdjustment, salaryBeforeCoefficient, payrollCompleteness, dedupeAppointmentReviews, qualityPenaltyForMonth } from "../_shared/payroll-calculations.ts";

const cors = { "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods":"POST, OPTIONS", "Content-Type":"application/json" };
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const normalize=(value:unknown)=>String(value??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("fr").replace(/[^a-z0-9]+/g," ").trim();
const dateOf=(value:unknown)=>{const text=String(value??"");const iso=text.match(/\d{4}-\d{2}-\d{2}/);if(iso)return iso[0];const fr=text.match(/(?:^|\D)(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:\D|$)/);return fr?fr[3]+"-"+fr[2].padStart(2,"0")+"-"+fr[1].padStart(2,"0"):"";};
const isWorkday=(value:unknown)=>{const date=dateOf(value);if(!date)return false;const day=new Date(date+"T12:00:00Z").getUTCDay();return day!==0&&day!==6;};
const noLatePenaltyDates=new Set(["2026-11-27"]);
const isNoLatePenaltyDate=(value:unknown)=>noLatePenaltyDates.has(dateOf(value));
const numeric=(value:unknown):number|null=>{if(value===null||value===undefined||value==="")return null;const match=String(value).replace(/\s/g,"").replace(",",".").match(/-?\d+(?:\.\d+)?/);return match?Number(match[0]):null;};
const field=(row:Record<string,unknown>,names:string[])=>{const set=new Set(names.map(normalize));const key=Object.keys(row||{}).find(item=>set.has(normalize(item)));return key?row[key]:null;};
const currentMonth=()=>{const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit"}).formatToParts(new Date());return parts.find(p=>p.type==="year")!.value+"-"+parts.find(p=>p.type==="month")!.value;};
const today=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const dateLabel=(date:string)=>new Date(date+"T12:00:00Z").toLocaleDateString("fr-FR",{timeZone:"UTC",weekday:"short",day:"numeric",month:"short"});
const money=(value:unknown,fallback=0)=>{const n=Number(value);return Number.isFinite(n)?Math.max(0,n):fallback;};
const legacyFixedRate = 4973.69;
function legacyFixedForNovember(employee: Record<string, any>, _historyEntries: any[], month: string) {
  const empty = { days: 0, euros: 0, rate: legacyFixedRate, amount: 0 };
  if (month !== "2026-11" || normalize(employee.previousStatus || employee.status) !== "autonome") return empty;
  const started = dateOf(employee.actualStart || employee.date);
  const ended = dateOf(employee.archivedAt);
  let days = 0;
  for (let day = 1; day <= 9; day++) {
    const date = "2026-11-" + String(day).padStart(2, "0");
    if ((!started || date >= started) && (!ended || date <= ended)) days++;
  }
  const euros = 100 * days / 30;
  return { days, euros, rate: legacyFixedRate, amount: Math.round(euros * legacyFixedRate) };
}
function salaryAdjustmentsForEmployee(adjustments: any[], employeeId: unknown, month: string) {
  return (Array.isArray(adjustments) ? adjustments : [])
    .filter((entry: any) => String(entry?.employeeId ?? entry?.employee_id ?? "") === String(employeeId) && entry?.month === month)
    .map((entry: any) => ({
      kind: String(entry?.kind || "adjustment"),
      label: String(entry?.label || "Régularisation"),
      amount: Math.round(Number(entry?.amount) || 0)
    }))
    .filter((entry: any) => entry.amount > 0);
}


Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"Méthode non autorisée."},405);
 try{
  const url=Deno.env.get("SUPABASE_URL")!;
  const publicKeys=JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")||"{}");
  const secretKeys=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}");
  const publicKey=publicKeys.default||Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey=secretKeys.default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authHeader=req.headers.get("Authorization")||"";
  const auth=createClient(url,publicKey,{global:{headers:{Authorization:authHeader}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:authError}=await auth.auth.getUser();
  if(authError||!user)return json({error:"Session invalide. Reconnecte-toi."},401);
  const admin=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:profile,error:profileError}=await admin.from("crm_profiles").select("id,username,display_name,role,is_active,employee_id").eq("id",user.id).maybeSingle();
  if(profileError)throw profileError;
  if(!profile||!profile.is_active||profile.role!=="caller"||user.app_metadata?.role!=="caller"||!profile.employee_id)return json({error:"Accès réservé au compte collaborateur actif."},403);
  const body=await req.json().catch(()=>({}));
  const month=typeof body.month==="string"&&/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)?body.month:currentMonth();
  const todayDate=today(),monthStart=month+"-01",monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10),malusStart=month==="2026-11"?"2026-11-10":monthStart,attendanceKey="local:cc_attendance_"+profile.employee_id;
  const {data:closedPeriod,error:closedPeriodError}=await admin.from("crm_payroll_periods").select("period_status,snapshot,verified_at,closed_at,revision").eq("pay_month",monthStart).maybeSingle();
  if(closedPeriodError)throw closedPeriodError;
  if(closedPeriod?.period_status==="closed"&&closedPeriod.snapshot&&typeof closedPeriod.snapshot==="object"){
    const snapshot=closedPeriod.snapshot as Record<string,any>;
    const ownRow=[...(Array.isArray(snapshot.entries)?snapshot.entries:[]),...(Array.isArray(snapshot.formerPayrollEntries)?snapshot.formerPayrollEntries:[])].find((item:any)=>String(item.employeeId)===String(profile.employee_id));
    if(!ownRow)return json({error:"Aucune rémunération clôturée n’est rattachée à cette fiche."},404);
    return json({month,username:profile.username,displayName:profile.display_name,employeeName:ownRow.name,baseSalary:ownRow.baseSalary,salaryAfterMaluses:ownRow.salaryBaseBeforeCoefficient,currentRankEstimate:ownRow.salary,nextRankEstimate:ownRow.nextRankSalary,rank:ownRow.rankName?{name:ownRow.rankName,coefficient:ownRow.rankCoefficient}:null,totalBonuses:ownRow.bonus,totalDeductions:ownRow.malus,bonusBreakdown:ownRow.bonusBreakdown,malusBreakdown:ownRow.malusBreakdown,maluses:ownRow.malusEvents||[],bonuses:ownRow.bonusEvents||[],salaryStatus:"closed",salaryIsFinal:true,period:{status:"closed",verifiedAt:closedPeriod.verified_at,closedAt:closedPeriod.closed_at,revision:closedPeriod.revision},completeness:ownRow.completeness});
  }
  const {data:rows,error:stateError}=await admin.from("crm_state").select("state_key,payload").in("state_key",["employees","kpiRows","controlRules","qualityHistory","appointmentReviewHistory","onboardingHistory","salaryAdjustments",attendanceKey]);
  if(stateError)throw stateError;
  const state=Object.fromEntries((rows||[]).map((row:any)=>[row.state_key,row.payload]));
  const appointmentQuery=await admin.from("crm_brokerlink_appointments").select("brokerlink_appointment_id,caller_employee_id,appointment_date,status_value,status_label").eq("caller_employee_id",String(profile.employee_id)).gte("appointment_date",monthStart).lte("appointment_date",monthEnd);
  if(appointmentQuery.error)throw appointmentQuery.error;
  const appointmentFacts=appointmentQuery.data||[];
  const syncQuery=await admin.from("crm_brokerlink_appointment_sync").select("covered_from,covered_to,last_success_at,unmapped_callers").eq("scope","LPP").maybeSingle();
  if(syncQuery.error)throw syncQuery.error;
  const appointmentSync=syncQuery.data||null;
  const requiredCoverageThrough=month>=currentMonth()?todayDate:monthEnd;
  const syncCoverageComplete=Boolean(appointmentSync?.covered_from&&appointmentSync?.covered_to&&String(appointmentSync.covered_from)<=monthStart&&String(appointmentSync.covered_to)>=requiredCoverageThrough);
  const employee=(Array.isArray(state.employees)?state.employees:[]).find((item:any)=>String(item?.id)===String(profile.employee_id));
  if(!employee)return json({error:"La fiche collaborateur liée à ce compte est introuvable."},404);
  const rules=state.controlRules?.salary&&typeof state.controlRules.salary==="object"?state.controlRules.salary:{};
  const qualityRulesQuery=await admin.from("crm_payroll_rule_versions").select("version,effective_from,effective_to,rules").eq("rule_key","quality_rejected_appointment").lte("effective_from",monthEnd).or("effective_to.is.null,effective_to.gte."+monthStart);
  if(qualityRulesQuery.error)throw qualityRulesQuery.error;
  const qualityPenalty=qualityPenaltyForMonth(month,qualityRulesQuery.data||[]);
  const qualityPenaltyAmount=qualityPenalty.amount;
  const legacyHistory=Array.isArray(state.onboardingHistory?.[String(employee.id)])?state.onboardingHistory[String(employee.id)]:Array.isArray(employee.onboardingHistory)?employee.onboardingHistory:[];
  const legacyFixed=legacyFixedForNovember(employee,legacyHistory,month);
  const legacyCommissionDetails=salaryAdjustmentsForEmployee(state.salaryAdjustments,employee.id,month);
  const legacyCommission=legacyCommissionDetails.reduce((sum:number,item:any)=>sum+item.amount,0);
  const fullMonthBaseSalary=money(rules.base,2000000),isNovember2026Prorata=month==="2026-11",baseSalary=isNovember2026Prorata?1500000:fullMonthBaseSalary,target=money(rules.rdvTarget,3);
  const configured={
    base:baseSalary,rdvTarget:target,rdv0:money(rules.rdv0,60000),rdv1:money(rules.rdv1,40000),rdv2:money(rules.rdv2,20000),
    lateGreen:money(rules.lateGreen),lateOrange:money(rules.lateOrange),lateRed:money(rules.lateRed),
    absenceHalf:money(rules.absenceHalf),absenceFull:money(rules.absenceFull),rdvBonusPerExtra:money(rules.rdvBonusPerExtra,10000),invalidAppointment:qualityPenaltyAmount
  };
  const settings={...configured};
  let demoDefaultsApplied=false;
  const names=new Set([employee.name,employee.brokerlinkAccountName,employee.brokerlinkId].filter(Boolean).map(normalize));
  const brokerlinkEmails=new Set([employee.brokerlinkEmail,employee.brokerlink_email,employee.email_brokerlink].filter(Boolean).map((value:string)=>String(value).trim().toLowerCase()));
  const allRows=Array.isArray(state.kpiRows)?state.kpiRows:[];
  const matched=allRows.filter((row:any)=>{
    const email=field(row,["brokerlink_email","email_brokerlink","agent_email","caller_email","user_email","email","courriel","mail"]);
    if(email)return brokerlinkEmails.has(String(email).trim().toLowerCase());
    const label=field(row,["collaborateur","employee","nom","nom_complet","collaborateur_nom","employee_name","telephoniste","caller","brokerlink_id","id_brokerlink"]);
    return label&&names.has(normalize(label));
  });
  let monthRows=matched.filter((row:any)=>{const d=dateOf(field(row,["date","jour","date_activite","created_at"]));return d>=monthStart&&d<=monthEnd;});
  const attendance=state[attendanceKey]&&typeof state[attendanceKey]==="object"?state[attendanceKey]:{};
  let lates=(Array.isArray(attendance.lates)?attendance.lates:[]).filter((item:any)=>{const d=dateOf(item.date);return d>=malusStart&&d<=monthEnd&&isWorkday(d)&&!isNoLatePenaltyDate(d);});
  let absences=(Array.isArray(attendance.absences)?attendance.absences:[]).filter((item:any)=>{const d=dateOf(item.date);return d>=malusStart&&d<=monthEnd&&isWorkday(d);});
  const demoMode=!(monthStart>=TELEPROSPECTING_PAY_FROM&&isTeleprospector(employee))&&profile.employee_id===3&&profile.username==="christelle.laivao"&&month===currentMonth()&&monthRows.length===0&&lates.length===0&&absences.length===0;
  if(demoMode){
    const demoDates=[month+"-10",month+"-11",month+"-12",month+"-13"];
    monthRows=[
      {date:demoDates[0],collaborateur:employee.name,rdv_pris:1,ouvertures_confirmees:1},
      {date:demoDates[1],collaborateur:employee.name,rdv_pris:3,ouvertures_confirmees:1},
      {date:demoDates[2],collaborateur:employee.name,rdv_pris:2,ouvertures_confirmees:2},
      {date:demoDates[3],collaborateur:employee.name,rdv_pris:2,ouvertures_confirmees:2}
    ];
    lates=[{date:demoDates[1],minutes:18,level:"orange"},{date:demoDates[2],minutes:6,level:"green"}];
    absences=[];
    // Example-only reference values. Real caller accounts always use the saved CRM settings unchanged.
    if(configured.rdv0===0&&configured.rdv1===0&&configured.rdv2===0){configured.rdv0=60000;configured.rdv1=40000;configured.rdv2=20000;demoDefaultsApplied=true;}
    if(configured.lateGreen===0&&configured.lateOrange===0&&configured.lateRed===0){configured.lateGreen=10000;configured.lateOrange=20000;configured.lateRed=40000;demoDefaultsApplied=true;}
    if(configured.absenceHalf===0&&configured.absenceFull===0){configured.absenceHalf=45455;configured.absenceFull=90909;demoDefaultsApplied=true;}
  }
  const schedule=employee.workSchedule&&typeof employee.workSchedule==="object"?employee.workSchedule:{};
  const scheduledStart=String(schedule.morningStart||schedule.afternoonStart||"");
  const scheduledStartMinutes=scheduledStart?Number(scheduledStart.slice(0,2))*60+Number(scheduledStart.slice(3,5)):null;
  if(scheduledStartMinutes!==null){
    const manualLateDates=new Set(lates.map((item:any)=>dateOf(item.date)));
    const absenceDates=new Set(absences.map((item:any)=>dateOf(item.date)));
    const firstLoginByDate=new Map<string,string>();
    const addLogin=(dateValue:unknown,timeValue:unknown)=>{
      const d=dateOf(dateValue),raw=String(timeValue??"").trim(),match=raw.match(/(?:^|T|\s)(\d{1,2}:\d{2})/);
      if(!d||d<monthStart||d>monthEnd||!isWorkday(d)||isNoLatePenaltyDate(d)||!match)return;
      const time=match[1].padStart(5,"0"),previous=firstLoginByDate.get(d);
      if(!previous||time<previous)firstLoginByDate.set(d,time);
    };
    for(const row of monthRows)addLogin(field(row,["date","jour","date_activite","created_at"]),field(row,["premiere_connexion","first_login","heure_premiere_connexion","h_1ere_co","first_connection"]));
    for(const row of Array.isArray(attendance.crm)?attendance.crm:[])addLogin(row.date,row.firstLogin||row.first_login||row.firstConnection||row.h_1ere_co);
    for(const [d,time] of firstLoginByDate){
      if(manualLateDates.has(d)||absenceDates.has(d))continue;
      const [hours,minutes]=time.split(":").map(Number),delay=hours*60+minutes-scheduledStartMinutes;
      if(delay<=0)continue;
      const level=delay<=10?"green":delay<=30?"orange":"red";
      lates.push({date:d,minutes:delay,level,source:"schedule"});
    }
  }
  // Reapply the payroll cutoff after demo rows and schedule-derived lateness have been added.
  lates=lates.filter((item:any)=>{const d=dateOf(item.date);return d>=malusStart&&d<=monthEnd&&isWorkday(d)&&!isNoLatePenaltyDate(d);});
  absences=absences.filter((item:any)=>{const d=dateOf(item.date);return d>=malusStart&&d<=monthEnd&&isWorkday(d);});
  const appointmentAliases=["rdv_pris","rendez_vous","appointments","appointment_count"];
  const openingAliases=["ouverture_validee","ouvertures_validees","ouverture_confirmee","ouvertures_confirmees","signature_confirmee","signatures_confirmees","signatures_validees","ouvertures_lpp","signatures_lca","confirmed_signatures","validated_signatures","signed_accounts","signatures","openings","validated_openings"];
  const perDay=new Map<string,number>(),opensByDay=new Map<string,number>();
  let appointmentTotal=0,openingsTotal=0,hasAppointmentData=false,hasOpeningData=false;
  for(const row of monthRows){
    const d=dateOf(field(row,["date","jour","date_activite","created_at"]));
    const appointments=numeric(field(row,appointmentAliases)),openings=numeric(field(row,openingAliases));
    if(d&&appointments!==null){hasAppointmentData=true;perDay.set(d,(perDay.get(d)||0)+appointments);appointmentTotal+=appointments;}
    if(openings!==null){hasOpeningData=true;openingsTotal+=openings;if(d)opensByDay.set(d,(opensByDay.get(d)||0)+openings);}
  }
  const absenceDays=new Set(absences.map((item:any)=>dateOf(item.date)));
  const statsDates=new Set(monthRows.map((row:any)=>dateOf(field(row,["date","jour","date_activite","created_at"]))).filter(Boolean));
  const expectedStatsStart=[monthStart,malusStart,dateOf(employee.actualStart||employee.date)].filter(Boolean).sort().at(-1)||monthStart;
  const statsThrough=todayDate<=monthEnd?new Date(Date.parse(todayDate+"T00:00:00Z")-86400000).toISOString().slice(0,10):monthEnd;
  const missingDailyStatsDates:string[]=[];
  for(let cursor=expectedStatsStart;cursor<=statsThrough;cursor=new Date(Date.parse(cursor+"T00:00:00Z")+86400000).toISOString().slice(0,10)){
    if(isWorkday(cursor)&&!absenceDays.has(cursor)&&!statsDates.has(cursor))missingDailyStatsDates.push(cursor);
  }
  const rdvAmount=(count:number)=>dailyProductionAdjustment(count,configured);
  const maluses:any[]=[];
  let productionMalus=0,missingRdv=0;
  for(const [date,count] of [...perDay.entries()].sort(([a],[b])=>a.localeCompare(b))){
    if(!isWorkday(date)||date<malusStart||date>=todayDate||absenceDays.has(date))continue;
    const adjustment=rdvAmount(count);
    if(adjustment<0){
      const amount=Math.abs(adjustment);productionMalus+=amount;missingRdv+=Math.max(0,target-count);
      maluses.push({date,label:dateLabel(date),kind:"rdv",detail:count+" rendez-vous sur "+target,amount});
    }
  }
  let lateMalus=0;
  for(const item of lates){
    const mins=numeric(item.minutes??item.duration??item.retardMinutes)??0;
    const level=String(item.level||item.color||item.severity||(mins<=10?"green":mins<=30?"orange":"red")).toLowerCase();
    const key=level.includes("red")||level.includes("rouge")?"lateRed":level.includes("orange")?"lateOrange":"lateGreen";
    const amount=configured[key as keyof typeof configured] as number;
    lateMalus+=amount;
    maluses.push({date:dateOf(item.date),label:dateLabel(dateOf(item.date)),kind:"late",detail:"Retard "+(key==="lateGreen"?"vert":key==="lateOrange"?"orange":"rouge")+" · "+mins+" min",minutes:mins,level:key,amount});
  }
  let absenceMalus=0;
  for(const item of absences){
    const text=normalize(item.duration||item.period||"");
    const half=String(item.halfDay||"").toLowerCase()==="true"||text.includes("demi")||text.includes("matin")||text.includes("apres");
    const amount=half?configured.absenceHalf:configured.absenceFull;
    absenceMalus+=amount;
    maluses.push({date:dateOf(item.date),label:dateLabel(dateOf(item.date)),kind:"absence",detail:"Absence · "+(half?"demi-journée":"journée"),amount});
  }
  const invalidAppointmentCategory=normalize("Rendez-vous non valable (fictif ou non conforme)");
  const employeeReviews=(Array.isArray(state.qualityHistory)?state.qualityHistory:[]).filter((item:any)=>{
    const date=dateOf(item?.date||item?.completedAt||item?.createdAt);
    const linkedId=item?.employeeId??item?.collaboratorId;
    const sameEmployee=linkedId!=null?String(linkedId)===String(employee.id):normalize(item?.employee||item?.collaborator||item?.name)===normalize(employee.name);
    const category=normalize(item?.category||item?.observationCategory||item?.theme);
    const invalid=category===invalidAppointmentCategory||item?.appointmentValidity==="invalid"||item?.invalidAppointment===true;
    return sameEmployee&&invalid&&date>=malusStart&&date<=monthEnd;
  });
  const appointmentReviewEntries=(Array.isArray(state.appointmentReviewHistory)?state.appointmentReviewHistory:[]).filter((item:any)=>{
    const date=dateOf(item?.date||item?.completedAt||item?.createdAt);
    const linkedId=item?.employeeId??item?.collaboratorId;
    const sameEmployee=linkedId!=null?String(linkedId)===String(employee.id):normalize(item?.employee||item?.collaborator||item?.name)===normalize(employee.name);
    return sameEmployee&&String(item?.status||"").toLowerCase()==="invalid"&&date>=malusStart&&date<=monthEnd;
  });
  const invalidReviewEvents=dedupeAppointmentReviews([
    ...employeeReviews.map((item:any)=>({...item,__source:"Écoute"})),
    ...appointmentReviewEntries.map((item:any)=>({...item,__source:"Contrôle qualité"}))
  ]);
  let invalidAppointmentMalus=0;
  for(const item of invalidReviewEvents){
    const appointmentId=String(item?.brokerlinkAppointmentId??item?.appointmentId??item?.appointment_id??"");
    const date=dateOf(item?.date||item?.completedAt||item?.createdAt||item?.created_at);
    const amount=configured.invalidAppointment;
    invalidAppointmentMalus+=amount;
    maluses.push({date,label:date?dateLabel(date):"Date de contrôle",kind:"invalidAppointment",detail:"Rendez-vous non valable · après "+String(item.__source).toLowerCase(),appointmentId:appointmentId||null,amount});
  }
  maluses.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const honoredStatuses=new Set(["effectue_signe","effectue_non_signe","non_argumente","effectue_delai"]);
  const neutralStatuses=new Set(["deplace","pending","annule"]);
  const honoredAppointments=appointmentFacts.filter((item:any)=>honoredStatuses.has(String(item.status_value||"").toLowerCase()));
  const noShowAppointments=appointmentFacts.filter((item:any)=>String(item.status_value||"").toLowerCase()==="lapin");
  const unknownAppointmentStatuses=appointmentFacts.filter((item:any)=>!honoredStatuses.has(String(item.status_value||"").toLowerCase())&&!["lapin",...neutralStatuses].includes(String(item.status_value||"").toLowerCase()));
  const presenceBonus=honoredAppointments.length*10000;
  const noShowMalus=noShowAppointments.length*10000;
  const totalDeductions=productionMalus+lateMalus+absenceMalus+invalidAppointmentMalus+noShowMalus;
  const bonuses:any[]=[];
  let productionBonuses=0;
  for(const [date,count] of [...perDay.entries()].sort(([a],[b])=>a.localeCompare(b))){
    if(!isWorkday(date)||date<malusStart||date>monthEnd||absenceDays.has(date))continue;
    const amount=rdvAmount(count);
    if(amount<=0)continue;
    const extraAppointments=Math.max(0,count-target);
    productionBonuses+=amount;
    bonuses.push({date,label:dateLabel(date),kind:"rdvBonus",detail:count+" rendez-vous réalisés · "+extraAppointments+" au-delà de l’objectif",extraAppointments,amount});
  }
  totalBonuses=productionBonuses+presenceBonus;
  for(const item of honoredAppointments)bonuses.push({date:item.appointment_date,label:dateLabel(item.appointment_date),kind:"presence",detail:"Rendez-vous honoré · "+String(item.brokerlink_appointment_id),amount:10000,appointmentId:item.brokerlink_appointment_id});
  for(const item of noShowAppointments)maluses.push({date:item.appointment_date,label:dateLabel(item.appointment_date),kind:"noShow",detail:"Lapin · "+String(item.brokerlink_appointment_id),amount:10000,appointmentId:item.brokerlink_appointment_id});
  maluses.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const salaryAfterMaluses=salaryBeforeCoefficient(baseSalary,totalBonuses,totalDeductions);
  const openingRank=hasOpeningData?rankFor(openingsTotal):null;
  const nextRank=openingRank?ranks[ranks.indexOf(openingRank)+1]||null:null;
  const remaining=openingRank&&nextRank?Math.max(0,nextRank.min-openingsTotal):null;
  const todayRdv=perDay.has(todayDate)?perDay.get(todayDate):null;
  const todayOpenings=opensByDay.get(todayDate)||0;
  const attendancePercent=demoMode?94:state[attendanceKey]?(Math.max(0,Math.round(100-(absences.length/22*100)))):null;
  const startDate=dateOf(employee.actualStart||employee.date);
  const tenureWeeks=startDate?Math.max(0,Math.floor((Date.now()-new Date(startDate+"T12:00:00Z").getTime())/(7*86400000))):null;
  const rdvMalusConfigured=[settings.rdv0,settings.rdv1,settings.rdv2].some(v=>v>0);
  const lateMalusConfigured=[settings.lateGreen,settings.lateOrange,settings.lateRed].some(v=>v>0);
  const absenceMalusConfigured=[settings.absenceHalf,settings.absenceFull].some(v=>v>0);
  const invalidAppointmentMalusConfigured=settings.invalidAppointment>0;
  const rdvBonusConfigured=settings.rdvBonusPerExtra>0;
  const completeness=payrollCompleteness({hasAppointments:hasAppointmentData,hasOpenings:hasOpeningData,unknownStatuses:unknownAppointmentStatuses.length,missingDailyDays:missingDailyStatsDates.length,syncCoverageComplete});
  const completenessMissing=completeness.missing;
  const salaryStatus=month>=currentMonth()?"provisional":completeness.status==="incomplete"?"incomplete":"open";
  if(monthStart>=TELEPROSPECTING_PAY_FROM && isTeleprospector(employee)){
    const [terms,events,booked,adjustments]=await Promise.all([
      admin.from("crm_payroll_contract_terms").select("employee_id,category,currency,monthly_amount,effective_from,effective_to,details,created_by").eq("employee_id",String(employee.id)).eq("category","teleprospecting_fixed_approval").lte("effective_from",monthEnd),
      readTeleprospectingRows(()=>admin.from("crm_payroll_manual_events").select("id,employee_id,event_type,event_date,event_status,activity,source_reference,justification,created_by,created_at",{count:"exact"}).eq("employee_id",String(employee.id)).in("event_type",["teleprospecting_signature","teleprospecting_signature_reversal","teleprospecting_source_reconciliation","teleprospecting_daily_malus_validation","teleprospecting_late_validation","teleprospecting_december_status"]).gte("event_date",monthStart).lte("event_date",monthEnd).order("id")),
      readTeleprospectingRows(()=>admin.from("crm_brokerlink_appointments").select("brokerlink_appointment_id,caller_employee_id,booked_date",{count:"exact"}).eq("campaign","LPP").eq("caller_employee_id",String(employee.id)).gte("booked_date",monthStart).lte("booked_date",monthEnd).order("brokerlink_appointment_id")),
      admin.from("crm_payroll_adjustments").select("amount,currency").eq("employee_id",String(employee.id)).eq("pay_month",monthStart)
    ]);
    for(const result of [terms,adjustments])if(result.error)throw result.error;
    const ledger=(adjustments.data||[]).filter((a:any)=>a.currency==="MGA").reduce((sum:number,a:any)=>sum+Number(a.amount||0),0);
    const policy=calculateTeleprospecting({employee,history:legacyHistory,month,today:todayDate,
      daily:teleprospectingDailyRows(monthRows,dateOf,attendance.crm),approvals:terms.data||[],signatureEvents:events,
      bookedAppointments:booked,invalidReviews:invalidReviewEvents,absences,lates,absenceDeduction:absenceMalus,
      adjustments:ledger+legacyCommission,adjustmentsPresent:Boolean((adjustments.data||[]).length||legacyCommissionDetails.length),attendanceKnown:Object.prototype.hasOwnProperty.call(state,attendanceKey),
      syncComplete:Boolean(syncCoverageComplete&&appointmentSync?.last_success_at&&appointmentSync?.unmapped_callers===0)});
    if(policy)return json({
      month,username:profile.username,displayName:profile.display_name,employeeName:employee.name,
      payPolicyVersion:policy.version,fixedPeriods:policy.fixedPeriods,signatureBonus:policy.signatureBonus,
      salaryStatus:month>=currentMonth()?"provisional":policy.completeness.status==="incomplete"?"incomplete":"open",salaryIsFinal:false,completeness:policy.completeness,
      baseSalary:policy.fixed,fullMonthBaseSalary:policy.fixed,isNovember2026Prorata:false,
      salaryAfterMaluses:policy.fixed==null?null:policy.fixed+policy.bonus-policy.malus,
      currentRankEstimate:policy.salary,nextRankEstimate:null,rank:null,nextRank:null,
      totalBonuses:policy.bonus,totalDeductions:policy.malus,productionBonuses:policy.productionBonus,
      presenceBonus:0,noShowMalus:0,productionMalus:policy.productionMalus,lateMalus:policy.lateMalus,
      absenceMalus:policy.absenceMalus,invalidAppointmentMalus:0,
      bonusBreakdown:{production:policy.productionBonus,signatures:policy.signatureBonus,honoredAppointments:0},
      malusBreakdown:{production:policy.productionMalus,lateness:policy.lateMalus,absence:policy.absenceMalus,noShow:0,quality:0},
      bonuses:[...policy.bonusEvents,...(policy.signatureBonus?[{kind:"signatures",detail:"Primes progressives de signatures confirmées",amount:policy.signatureBonus}]:[])],
      maluses:policy.malusEvents,
      appointmentsToday:todayRdv,appointmentsTotal:hasAppointmentData?appointmentTotal:null,
      openingsToday:hasOpeningData?todayOpenings:null,openingsTotal:policy.signatureCount,
      appointmentTarget:3,lateCount:lates.length,absenceCount:absences.length,attendancePercent,tenureWeeks,
      manualAdjustments:ledger,legacyCommission,legacyFixedProrata:0,
      hasKpiData:hasAppointmentData,hasOpeningData,hasAttendanceData:Object.prototype.hasOwnProperty.call(state,attendanceKey),
      configuration:configured,updatedAt:new Date().toISOString()
    });
  }
  return json({
    month,username:profile.username,displayName:profile.display_name,employeeName:employee.name,salaryStatus,salaryIsFinal:false,completeness:{status:completeness.status,missing:completenessMissing},appliedRuleVersions:{qualityRejectedAppointment:qualityPenalty},appointmentSync:{coveredFrom:appointmentSync?.covered_from||null,coveredTo:appointmentSync?.covered_to||null,lastSuccessAt:appointmentSync?.last_success_at||null},
    baseSalary,fullMonthBaseSalary,isNovember2026Prorata,salaryAfterMaluses,totalDeductions,totalBonuses,productionBonuses,presenceBonus,noShowMalus,productionMalus,lateMalus,absenceMalus,invalidAppointmentMalus,bonusBreakdown:{production:productionBonuses,honoredAppointments:presenceBonus},malusBreakdown:{production:productionMalus,lateness:lateMalus,absence:absenceMalus,noShow:noShowMalus,quality:invalidAppointmentMalus},
    legacyFixedDays:legacyFixed.days,legacyFixedEuro:legacyFixed.euros,legacyFixedRate:legacyFixed.rate,legacyFixedProrata:legacyFixed.amount,
    legacyCommission,legacyCommissionDetails,
    currentRankEstimate:openingRank?Math.round(salaryAfterMaluses*openingRank.coefficient)+legacyFixed.amount+legacyCommission:null,
    nextRankEstimate:nextRank?Math.round(salaryAfterMaluses*nextRank.coefficient)+legacyFixed.amount+legacyCommission:null,
    rank:openingRank?{name:openingRank.name,min:openingRank.min,coefficient:openingRank.coefficient}:null,
    nextRank:nextRank?{name:nextRank.name,min:nextRank.min,coefficient:nextRank.coefficient}:null,
    openingsRemaining:remaining,appointmentsToday:todayRdv,appointmentTarget:target,appointmentsTotal:hasAppointmentData?appointmentTotal:null,
    openingsToday:hasOpeningData?todayOpenings:null,lateCount:lates.length,absenceCount:absences.length,attendancePercent,tenureWeeks,
    missingRdv:hasAppointmentData?missingRdv:null,productionDays:perDay.size,honoredAppointmentCount:honoredAppointments.length,noShowAppointmentCount:noShowAppointments.length,unknownAppointmentStatusCount:unknownAppointmentStatuses.length,maluses,bonuses,
    configuration:configured,settings,demoDefaultsApplied,
    hasKpiData:hasAppointmentData,hasOpeningData,hasAttendanceData:Object.prototype.hasOwnProperty.call(state,attendanceKey),
    rdvMalusConfigured,lateMalusConfigured,absenceMalusConfigured,invalidAppointmentMalusConfigured,rdvBonusConfigured,demoMode,updatedAt:new Date().toISOString()
  });
 }catch(error){console.error("my-salary:",error);return json({error:"Impossible de charger ton estimation de salaire pour le moment."},500);}
});
