import {STATUS,LABELS,feedbackOf,filterAppointments,appointmentFacts,counselorKey,appointmentMetrics,selectMetricRows,crossAppointments,compareAppointmentMetrics,METRICS,zurichClock} from "./brokerlink-analytics.mjs";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const shift=(s,n)=>{const d=new Date(s+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const fmt=s=>s?new Date(s.slice(0,10)+"T12:00:00Z").toLocaleDateString("fr-FR",{day:"numeric",month:"short",timeZone:"UTC"}):"—";
const pct=n=>n==null?"Non disponible":n.toLocaleString("fr-FR",{maximumFractionDigits:1})+" %";
const rateKeys=new Set(["presence","noShowRate","argumentation","transformation","eligibleTransformation","coverage","offTargetRate","notArgumentedRate"]);
const val=(k,m)=>rateKeys.has(k)?(m?.value==null?"—":pct(m.value)):String(m?.value??"—");
const tabs=[["overview","Vue d’ensemble"],["individual","Analyse individuelle"],["cross","Analyse croisée"],["journal","Journal des débriefs"],["agenda","Agenda & suivi"]];
const root=document.getElementById("screen-appointments");
if(root){
 let investigation=[],crossMotif="",rows=[],tab="overview",from=shift(zurichClock().day,-29),to=zurichClock().day,dateType="rdv",filters={},busy=false,error="",coverage=false,stamp="",request=0,loaded="",page=0,metric="presence",mode="caller_employee_id",selected=[],agenda="week",focus=to,drill="",pair=null,sort="recent",group="",previous=null,compareBusy=false,detail=null;
 const can=()=>!!(window.crmCanPage?.("appointments")&&window.crmCloudIsReady?.());
 const people=()=>{const s=window.crmGetLocalState?.()||{};return [...(s.employees||[]),...(s.archivedEmployees||[])]};
 const person=id=>String(id||"").startsWith("external:")?String(id).slice(9):id==null||id===""?"Non attribué":people().find(p=>String(p.id)===String(id))?.name||"Fiche indisponible";
 const label=v=>LABELS[v]||v||"—";
 const listValues=(key,feedback=false)=>[...new Set(rows.map(r=>feedback?feedbackOf(r)[key]:r[key]).filter(v=>v!=null&&v!==""))].sort((a,b)=>String(a).localeCompare(String(b),"fr"));
 const options=(items,values=[],placeholder="Tous")=>'<option value="">'+esc(placeholder)+'</option>'+items.map(([v,l])=>'<option value="'+esc(v)+'" '+(values.includes(String(v))?"selected":"")+'>'+esc(l)+'</option>').join("");
 const keyFor=(r,key)=>key==="counselor_employee_id"?counselorKey(r):String(r[key]??"");
 const optPeople=key=>[...new Set(rows.map(r=>keyFor(r,key)).filter(Boolean))].map(id=>[id,person(id)]);
 const field=(key,title,items,multi=false)=>'<label>'+esc(title)+'<select data-filter="'+key+'" '+(multi?'multiple size="3"':"")+'>'+options(items,filters[key]||[])+'</select></label>';
 const btn=(act,text,extra="")=>'<button type="button" data-act="'+act+'" '+extra+'>'+text+'</button>';
 const metricOptions=()=>Object.entries(METRICS).map(([k,m])=>[k,m.label]).concat([["motif","Motif sélectionné"]]);
 const select=(id,title,items,current)=>'<label>'+esc(title)+'<select data-control="'+id+'">'+items.map(([v,l])=>'<option value="'+esc(v)+'" '+(String(v)===String(current)?"selected":"")+'>'+esc(l)+'</option>').join("")+'</select></label>';
 const match=(source=rows)=>source.filter(r=>{
   const f=feedbackOf(r);
   for(const [k,values] of Object.entries(filters)){
     if(k==="week"){const d=new Date(r.appointment_date+"T12:00:00Z");if(!Number.isFinite(+d)||shift(r.appointment_date,-((d.getUTCDay()+6)%7))!==values)return false;continue;}
     if(!Array.isArray(values)||!values.length)continue;
     const v=k==="externalCounselor"?counselorKey(r):k==="failure"?(["effectue_non_signe","non_argumente","effectue_delai"].includes(r.status_value)?"yes":"no"):k==="unassigned"?(r.counselor_employee_id?"no":"yes"):k==="feedback"?(r.feedback_received===true?"yes":r.feedback_received===false?"no":"unknown"):
       k==="partner"?(r.counselor_employee_id?"internal":r.counselor_name?"external":"unassigned"):
       k in f?f[k]:r[k];
     if(!values.includes(String(v??"")))return false;
   }
   if(filters.search&&!filterAppointments([r],{search:filters.search}).length)return false;
   if(pair&&(String(r.caller_employee_id??"")!==pair[0]||counselorKey(r)!==pair[1]))return false;
   return true;
 });
 const eligible=list=>list.filter(r=>!r.quality_refused);
 async function fetchRange(a,b,type){
   const db=window.crmSupabase;
   const sync=await db.from("crm_brokerlink_appointment_sync").select("*").eq("scope","LPP").maybeSingle();
   const ex=await db.rpc("crm_brokerlink_appointment_quality_exclusions",{p_from:a,p_to:b,p_date_type:type});
   const excluded=new Set(Array.isArray(ex.data)?ex.data.map(String):[]);
   const base="brokerlink_appointment_id,campaign,appointment_type,caller_employee_id,counselor_employee_id,booked_date,appointment_date,appointment_time,status_value,feedback_contact,feedback_argumentation,feedback_argumentation_reason,feedback_result,feedback_non_signature_reason,feedback_submitted_at";
   let extended=true, result=[], col=type==="prise"?"booked_date":"appointment_date";
   for(let offset=0;offset<30000;offset+=500){
     const read=()=>db.from("crm_brokerlink_appointments").select(base+(extended?",counselor_name,booked_at,feedback_received,feedback_details":"")).gte(col,a).lte(col,b).order(col,{ascending:false}).order("brokerlink_appointment_id").range(offset,offset+499);
     let res=await read();
     if(res.error&&extended&&["42703","PGRST204"].includes(res.error.code)){extended=false;res=await read()}
     if(res.error)throw new Error("Lecture des rendez-vous indisponible.");
     result.push(...(res.data||[]));if((res.data||[]).length<500)break;
   }
   const s=sync.data||{}, fresh=s.v12_last_success_at&&Date.now()-Date.parse(s.v12_last_success_at)<=26*3600000&&(!s.v12_last_failure_at||Date.parse(s.v12_last_success_at)>=Date.parse(s.v12_last_failure_at));
   return {rows:result.map(r=>({...r,quality_refused:excluded.has(String(r.brokerlink_appointment_id))})),complete:!!(extended&&!sync.error&&!ex.error&&fresh&&s.v12_from<=a&&s.v12_to>=b&&result.length<30000),stamp:s.v12_last_success_at||s.last_success_at||"",extended,exclusions:!ex.error};
 }
 async function load(){
   if(!can()){error="Accès indisponible pour ce profil.";render();return}
   if(!from||!to||from>to||(Date.parse(to)-Date.parse(from))/86400000>91){error="Choisissez une période de 1 à 92 jours.";render();return}
   const id=++request;busy=true;error="";previous=null;page=0;render();
   try{const r=await fetchRange(from,to,dateType);if(id!==request)return;rows=r.rows;coverage=r.complete;stamp=r.stamp;loaded=[from,to,dateType].join("|");
     if(!coverage)error="Couverture partielle ou synchronisation V1.2 non confirmée. Les résultats restent indicatifs.";
   }catch(e){if(id===request){rows=[];coverage=false;error=e.message;loaded=""}}
   finally{if(id===request){busy=false;render()}}
 }
 function icon(k){const paths={booked:"M4 6h16v14H4z M8 3v5 M16 3v5 M4 10h16",presence:"M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 7a4 4 0 0 1 0 8 M20 21v-2a4 4 0 0 0-2-3.5",argumentation:"M12 3 3 8l9 5 9-5-9-5 M3 12l9 5 9-5 M3 16l9 5 9-5",transformation:"M12 4a8 8 0 1 0 8 8 M12 8a4 4 0 1 0 4 4 M12 12l8-8 M17 4h3v3",coverage:"M5 4h14v16H5z M8 12l3 3 5-6"};return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+(paths[k]||paths.booked)+'"/></svg>'}
 function kpi(k,m){return btn("drill",'<i class="bl-kpi-icon">'+icon(k)+'</i><span class="bl-kpi-copy"><small>'+esc(METRICS[k].label)+'</small><strong>'+esc(val(k,m))+'</strong><span>'+esc(k==="booked"?"Cohorte sélectionnée":m.numerator+" / "+m.denominator)+'</span></span>','class="bl-kpi" data-key="'+k+'" title="'+esc(METRICS[k].formula)+'"')}
 const note=t=>'<p class="bl-note">'+esc(t)+'</p>';
 const box=(title,html)=>'<section class="bl-box"><h3>'+esc(title)+'</h3>'+html+'</section>';
 const groupBy=(list,fn)=>{const m=new Map();for(const r of list){const k=fn(r);if(!m.has(k))m.set(k,[]);m.get(k).push(r)}return m};
function trend(list){
   const weeks=groupBy(list,r=>{const d=new Date(r.appointment_date+"T12:00:00Z");return Number.isFinite(+d)?shift(r.appointment_date,-((d.getUTCDay()+6)%7)):""});
   const data=[...weeks].filter(([d])=>d).sort().map(([day,rs])=>({day,m:appointmentMetrics(rs)}));
   const series=[["presence","#80e95a","Présence"],["argumentation","#b18af5","Argumentation"],["transformation","#ff82b9","Transformation"]];
   const X=i=>48+(data.length<=1?0:i*510/(data.length-1)),Y=v=>155-v*1.35;
   const grid=[0,25,50,75,100].map(v=>'<line x1="48" x2="558" y1="'+Y(v)+'" y2="'+Y(v)+'" stroke="#654259" stroke-opacity=".65"/><text x="40" y="'+(Y(v)+4)+'" text-anchor="end">'+v+'%</text>').join("");
   const plots=series.map(([k,color])=>{
     let segments=[],seg=[];data.forEach((w,i)=>{const v=w.m[k].value;if(v==null){if(seg.length)segments.push(seg);seg=[]}else seg.push([X(i),Y(v),w.day,v])});if(seg.length)segments.push(seg);
     return segments.map(points=>'<polyline fill="none" stroke="'+color+'" stroke-width="3" stroke-linejoin="round" points="'+points.map(p=>p[0]+","+p[1]).join(" ")+'"/>'+points.map(([x,y,day,v])=>
       '<circle cx="'+x+'" cy="'+y+'" r="5" fill="'+color+'" stroke="#281729" stroke-width="1.5" tabindex="0" role="button" aria-label="'+esc(METRICS[k].label+" · "+fmt(day)+" · "+pct(v))+'" data-act="week" data-week="'+day+'" data-key="'+k+'"><title>'+esc(METRICS[k].label+" · "+pct(v))+'</title></circle>').join("")).join("");
   }).join("");
   const dates=data.map((w,i)=>data.length>8&&i%Math.ceil(data.length/8)!==0?"":'<text x="'+X(i)+'" y="179" text-anchor="middle">'+esc(fmt(w.day))+'</text>').join("");
   return box("Évolution des indicateurs",data.length?'<svg class="bl-line-chart" viewBox="0 0 585 190" aria-label="Évolution hebdomadaire des taux">'+grid+plots+dates+'</svg><div class="bl-legend">'+series.map(([k,c,l])=>'<span><i style="background:'+c+'"></i>'+l+'</span>').join("")+'</div>':note("Aucune donnée sur la période."));
 }
 function distributions(list){
   return ["status_value","motif","raison_non_signe","impossible_precision","argumentation_non_raison","deplace_par"].map((k,i)=>{
     const groups=groupBy(list,r=>i===0?r[k]:feedbackOf(r)[k]);
     return box(["Statuts","Motifs","Non-signature","Hors cible","Non-argumentation","Origine des reports"][i],
       [...groups].filter(([v])=>v).sort((a,b)=>b[1].length-a[1].length).map(([v,rs])=>
        btn("distribution",'<span>'+esc(i===0?STATUS[v]||v:label(v))+" · "+rs.length+'</span><i class="bl-bar"><i style="width:'+(100*rs.length/Math.max(1,list.length))+'%"></i></i>','data-field="'+k+'" data-value="'+esc(v)+'"')).join("")||note("Non renseigné."));
   }).join("");
 }
 function similar(a,b){
   const signature=rs=>{const counts=new Map();for(const r of rs){const src=feedbackOf(r).source;if(!r.campaign||!r.appointment_type||!src)return null;const k=JSON.stringify([r.campaign,r.appointment_type,src]);counts.set(k,(counts.get(k)||0)+1)}return counts};
   const x=signature(a),y=signature(b);if(!x||!y||!a.length||!b.length)return false;return [...new Set([...x.keys(),...y.keys()])].every(k=>Math.abs((x.get(k)||0)/a.length-(y.get(k)||0)/b.length)<=0.1);
 }
 function overview(list){
   const m=appointmentMetrics(list),colors=["#80e95a","#f477ac","#b18af5","#ffd166","#ff627d"];
   const outcomes=[["signed","Signés"],["unsigned","Non signés"],["reflection","En réflexion"],["notArgumented","Non argumentés"],["noShow","Lapins"]];
   const count=k=>m[k].value;
   const total=outcomes.reduce((n,[k])=>n+count(k),0);let pos=0;
   const stops=outcomes.map(([k],i)=>{const start=pos;pos+=total?100*count(k)/total:0;return colors[i]+" "+start+"% "+pos+"%"}).join(",");
   const donut=(gradient,center,sub)=>'<div class="bl-donut" style="background:conic-gradient('+gradient+')"><div><strong>'+esc(center)+'</strong><small>'+esc(sub)+'</small></div></div>';
   const distribution=box("Répartition des résultats",'<div class="bl-donut-row">'+donut(total?stops:"#533249 0% 100%",total,"RDV")+
     '<div class="bl-result-list">'+outcomes.map(([k,l],i)=>btn("outcome",'<i style="background:'+colors[i]+'"></i><span>'+esc(l)+'</span><b>'+count(k)+'</b>','data-key="'+k+'"')).join("")+'</div></div>');
   const failures=list.filter(r=>!r.quality_refused&&["effectue_non_signe","non_argumente","effectue_delai"].includes(r.status_value)&&!!feedbackOf(r).motif);
   const motifs=[...groupBy(failures,r=>feedbackOf(r).motif)].sort((a,b)=>b[1].length-a[1].length);
   const reasons=box("Motifs renseignés",motifs.length?motifs.slice(0,5).map(([v,rs],i)=>btn("failureMotif",'<span>'+esc(label(v))+'</span><i class="bl-bar"><i style="width:'+(100*rs.length/failures.length)+'%;background:'+colors[(i+1)%colors.length]+'"></i></i><b>'+pct(100*rs.length/failures.length)+'</b>','data-value="'+esc(v)+'"')).join(""):note("Aucun motif renseigné."));
   const att=box("Points d’attention",[
     ["noShow","Lapins à examiner",m.noShow.value],["offTarget","Hors cible",m.offTarget.value],
     ["missing","Débriefs manquants connus",m.missing.value]
   ].map(([k,l,n])=>btn("drill",'<span>'+l+'</span><b>'+n+'</b>','data-key="'+k+'"')).join("")+note("Pistes de vérification, sans attribution automatique."));
   const cov=m.coverage,cp=cov.value||0;
   const cover=box("Couverture des débriefs",'<div class="bl-donut-row">'+donut("#f477ac 0% "+cp+"%,#533249 "+cp+"% 100%",pct(cov.value),"Couverture")+
     '<div>'+btn("drill",cov.numerator+" / "+cov.denominator+" échus renseignés",'data-key="coverage"')+
     btn("drill",m.missing.value+" manquants connus",'data-key="missing"')+note("Les anciens débriefs non vérifiés sont exclus du taux.")+'</div></div>');
   const quick=box("Accès rapide",[["offTarget","Hors cible"],["notArgumented","Non argumentés"],["noShow","Lapins"],["missing","Débriefs manquants"]].map(([k,l])=>btn("drill",l,'data-key="'+k+'"')).join(""));
   return '<div class="bl-kpis">'+["booked","presence","argumentation","transformation","coverage"].map(k=>kpi(k,m[k])).join("")+'</div>'+
     '<div class="bl-overview-top">'+distribution+reasons+att+'</div><div class="bl-overview-bottom">'+trend(list)+cover+'</div>'+quick+
     '<details class="bl-box"><summary>Répartitions complémentaires et comparaison</summary><div class="bl-grid">'+distributions(list)+'</div>'+
     box("Comparaison de période",btn("compare",compareBusy?"Chargement…":"Comparer à la période précédente",compareBusy?"disabled":"")+
      (previous?["presence","argumentation","transformation","coverage"].map(k=>{const c=compareAppointmentMetrics(list,match(previous.rows),k,{minDenominator:10,comparable:coverage&&previous.complete&&similar(list,match(previous.rows))});
        return note(METRICS[k].label+" · "+pct(c.current?.value)+" contre "+pct(c.previous?.value)+(c.reliable?" · écart "+c.change?.toFixed(1)+" points":" · comparaison insuffisante"));}).join(""):"")+
      note("Seuil proposé de 10 observations par période, composition comparable à 10 points près par campagne, type et source. Aucune alerte automatique."))+'</details>';
 }
 function individual(list){
   const opts=optPeople(mode);
   const chosen=selected.length?list.filter(r=>selected.includes(keyFor(r,mode))):[];
   const internal=people().filter(p=>String(p.occupation||p.metier||p.profession||"").toLowerCase().includes(mode==="counselor_employee_id"?"conseill":"teleprospection"));
   for(const p of internal)if(!opts.some(([id])=>String(id)===String(p.id)))opts.push([p.id,p.name]);
   return box("Comparer les collaborateurs",select("mode","Métier",[["caller_employee_id","Téléprospection"],["counselor_employee_id","Conseillers"]],mode)+
    '<label>Collaborateurs<select multiple size="4" data-control="people">'+opts.map(([id,n])=>'<option value="'+esc(id)+'" '+(selected.includes(String(id))?"selected":"")+'>'+esc(n)+'</option>').join("")+'</select></label>'+
    (!opts.length?note("Aucun conseiller associé pour le moment."):""))+
    (!chosen.length?note("Sélectionnez un ou plusieurs collaborateurs disposant de données."):selected.map(id=>{
      const rs=chosen.filter(r=>keyFor(r,mode)===id),m=appointmentMetrics(rs);
      return box(person(id),'<div class="bl-kpis">'+["booked","honored","presence","argumentation","signed","transformation","eligibleTransformation","offTarget","missing"].map(k=>kpi(k,m[k])).join("")+'</div>'+
       btn("individualJournal","Voir les rendez-vous",'data-id="'+esc(id)+'"')+
       (!id.startsWith("external:")&&window.crmCanPage?.("profile")?btn("profile","Fiche collaborateur",'data-id="'+esc(id)+'"'):"")+
       (rs.length?trend(rs)+distributions(rs):note("En attente d’activité associée.")));
    }).join(""));
 }
 function cross(list){
   const x=crossAppointments(list,metric==="motif"?"booked":metric),a=x.callers,b=x.counselors;
   const control=select("metric","Indicateur",metricOptions(),metric)+(metric==="motif"?select("crossMotif","Motif",listValues("motif",true).map(v=>[v,label(v)]),crossMotif):"");
   if(!a.length||!b.length)return box("Matrice téléprospecteurs × conseillers",control+note("Aucune donnée dans ce périmètre."));
   const show=(c)=>metric==="motif"?String(c.rows.filter(r=>feedbackOf(r).motif===crossMotif&&!!crossMotif).length):val(metric,c.metric);
   const cell=(u,v)=>{const c=x.cells.get(JSON.stringify([u,v]));return c?btn("cell",esc(show(c))+"<small>"+c.count+" RDV</small>",'data-a="'+esc(u)+'" data-b="'+esc(v)+'" class="'+(c.metric.denominator<10?"bl-low":"")+'"'):"—"};
   const table=b.length<=20&&a.length<=40?'<div class="bl-scroll"><table><thead><tr><th>Teleprospection</th>'+b.map(v=>'<th>'+esc(person(v.id))+'</th>').join("")+'<th>Total</th></tr></thead><tbody>'+a.map(u=>'<tr><th>'+esc(person(u.id))+'</th>'+b.map(v=>'<td>'+cell(u.id,v.id)+'</td>').join("")+'<td>'+esc(show(u))+' · '+u.count+'</td></tr>').join("")+'<tr><th>Total</th>'+b.map(v=>'<td>'+esc(show(v))+' · '+v.count+'</td>').join("")+'<td>'+list.length+'</td></tr></tbody></table></div>':
     note("Matrice volumineuse : liste des couples ci-dessous.")+[...x.cells].slice(page*25,page*25+25).map(([key])=>{const [u,v]=JSON.parse(key);return '<p>'+esc(person(u))+' × '+esc(person(v))+' '+cell(u,v)+'</p>'}).join("")+pager(x.cells.size);
   return box("Matrice téléprospecteurs × conseillers",control+note("Cellules atténuées sous 10 observations, seuil descriptif non validé. Comparez aussi campagne, type et source. Les écarts sont des pistes d’investigation.")+table);
 }
 function pager(n){const pages=Math.max(1,Math.ceil(n/25));page=Math.min(page,pages-1);return '<div class="bl-pager">'+btn("prev","Précédent",page?"":"disabled")+' '+(page+1)+' / '+pages+' '+btn("next","Suivant",page+1<pages?"":"disabled")+' · '+n+' résultats</div>'}
 function journal(list){
   let rs=drill?selectMetricRows(list,drill):[...list];
   rs=[...rs].sort((a,b)=>String(b.appointment_date).localeCompare(String(a.appointment_date))||String(b.brokerlink_appointment_id).localeCompare(String(a.brokerlink_appointment_id)));
   const groupFn=r=>group==="motif"?label(feedbackOf(r).motif):group==="caller"?person(r.caller_employee_id):group==="counselor"?person(r.counselor_employee_id):r.appointment_date?.slice(0,7)||"—";
   if(group)rs.sort((a,b)=>groupFn(a).localeCompare(groupFn(b),"fr"));
   if(sort==="old")rs.reverse();
   const paging=pager(rs.length);
   return box("Journal des derniers débriefs", (drill?note("Indicateur : "+METRICS[drill].label)+btn("clearDrill","Retirer le filtre indicateur"):"")+
    (investigation.length?note("Investigation : "+investigation.length+" cas sélectionné(s).")+btn("investigate","Préparer l’action qualité")+btn("clearInvestigation","Effacer la sélection"):"")+select("sort","Tri",[["recent","Plus récents"],["old","Plus anciens"]],sort)+select("group","Regrouper",[["","Aucun"],["motif","Motif"],["caller","Téléprospecteur"],["counselor","Conseiller"],["month","Mois"]],group)+paging+
    '<div class="bl-scroll"><table><thead><tr>'+["Date RDV","Téléprospecteur","Conseiller","Campagne","Statut","Débrief","Détail"].map(x=>'<th>'+x+'</th>').join("")+'</tr></thead><tbody>'+
    rs.slice(page*25,page*25+25).map((r,i)=>{const f=feedbackOf(r);return '<tr><td>'+fmt(r.appointment_date)+'</td><td>'+esc(person(r.caller_employee_id))+'</td><td>'+esc(r.counselor_name||person(r.counselor_employee_id))+'</td><td>'+esc(r.campaign||"—")+'</td><td>'+esc(STATUS[r.status_value]||"Inconnu")+'</td><td>'+esc(label(f.motif||f.resultat))+'</td><td>'+btn("detail","Ouvrir",'data-id="'+esc(r.brokerlink_appointment_id)+'"')+btn("sample",investigation.includes(String(r.brokerlink_appointment_id))?"Retirer":"Sélectionner",'data-id="'+esc(r.brokerlink_appointment_id)+'"')+'</td></tr>'}).join("")+
    '</tbody></table></div>'+(rs.length?"":note("Aucun résultat correspondant.")));
 }
 function agendaView(list){
   const d=new Date(focus+"T12:00:00Z"),start=agenda==="month"?focus.slice(0,7)+"-01":agenda==="week"?shift(focus,-((d.getUTCDay()+6)%7)):focus;
   const end=agenda==="month"?shift(new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)).toISOString().slice(0,10),-1):agenda==="week"?shift(start,6):start;
   const days=[];for(let x=start;x<=end;x=shift(x,1))days.push(x);
   const now=zurichClock().day;
   return box("Agenda en lecture seule",select("agenda","Vue",[["day","Jour"],["week","Semaine"],["month","Mois"],["list","Liste"]],agenda)+
    '<label>Date de référence<input type="date" data-control="focus" value="'+focus+'"></label>'+
    (agenda==="list"?btn("agendaJournal","Afficher la liste"): '<div class="bl-calendar">'+days.map(d=>box(fmt(d),list.filter(r=>r.appointment_date===d).map(r=>btn("detail",esc(r.appointment_time||"—")+" · "+esc(person(r.caller_employee_id)),'data-id="'+esc(r.brokerlink_appointment_id)+'"')).join("")||note("Aucun RDV"))).join("")+'</div>'))+
    box("Suivi",["postponed","reflection","missing"].map(k=>btn("drill",esc(METRICS[k].label)+" · "+appointmentMetrics(list)[k].value,'data-key="'+k+'"')).join("")+
      btn("unassigned","Conseiller non attribué")+
      note("Les délais de réponse client restent distincts des délais de saisie des débriefs."));
 }
 function render(){
   if(!can()){root.innerHTML=note("Accès indisponible pour ce profil.");return}
   const list=match(),advanced=root.querySelector("#blAdvanced")?.open||false,filterOpen=root.querySelector("#blFilters")?.open||false;
   const basic=field("caller_employee_id","Téléprospecteurs",optPeople("caller_employee_id"),true)+field("counselor_employee_id","Conseillers",optPeople("counselor_employee_id"),true)+
     field("campaign","Campagne",listValues("campaign").map(v=>[v,v]))+field("appointment_type","Type",listValues("appointment_type").map(v=>[v,v]))+
     field("status_value","Statut",Object.entries(STATUS))+field("partner","Attribution",[["internal","Interne lié"],["external","Partenaire"],["unassigned","Non attribué"]]);
   const adv=["contact","argumentation","argumentation_non_raison","resultat","raison_non_signe","motif","impossible_precision","deplace_par","source"].map((k,i)=>field(k,["Présence","Argumentation","Non-argumentation","Résultat","Non-signature","Motif","Précision hors cible","Report demandé par","Source"][i],listValues(k,true).map(v=>[v,label(v)]))).join("")+
     field("feedback","Débrief",[["yes","Renseigné"],["no","Absent"],["unknown","Non vérifié"]]);
   root.innerHTML='<div class="cc-bl"><header class="bl-hero"><div><small>PILOTAGE · QUALITÉ</small><h1>Rendez-vous &amp; Débriefs</h1><p>Analysez les rendez-vous, vérifiez les motifs et préparez le suivi qualité.</p></div>'+btn("period",esc(fmt(from)+" – "+fmt(to)),'class="bl-period-button"')+'</header>'+
    '<nav class="bl-tabs">'+tabs.map(([id,l])=>btn("tab",esc(l),'data-tab="'+id+'" aria-pressed="'+(tab===id)+'"')).join("")+'</nav>'+
    '<details id="blFilters" class="bl-filter-panel" '+(filterOpen?"open":"")+'><summary>Période et filtres</summary><form id="blPeriod" class="bl-filters"><label>Du<input type="date" name="from" value="'+from+'" required></label><label>Au<input type="date" name="to" value="'+to+'" required></label>'+
    '<label>Cohorte<select name="type"><option value="rdv" '+(dateType==="rdv"?"selected":"")+'>Date du rendez-vous</option><option value="prise" '+(dateType==="prise"?"selected":"")+'>Date de prise</option></select></label><button>Actualiser</button></form>'+
    '<div class="bl-filters"><label>Recherche<input id="blSearch" value="'+esc(filters.search||"")+'" placeholder="Rechercher…"></label>'+basic+btn("reset","Réinitialiser")+'</div>'+
    '<details id="blAdvanced" '+(advanced?"open":"")+'><summary>Filtres de débrief</summary><div class="bl-filters">'+adv+'</div></details>'+
    '</details>'+note("Dernière synchronisation confirmée : "+(stamp?new Date(stamp).toLocaleString("fr-FR",{timeZone:"Europe/Zurich"}):"non disponible")+" · Europe/Zurich")+
    (error?'<p class="bl-error" role="status">'+esc(error)+'</p>':"")+
    (busy?note("Chargement…"):tab==="overview"?overview(list):tab==="individual"?individual(list):tab==="cross"?cross(list):tab==="journal"?journal(list):agendaView(list))+
    note("Lecture seule de Brokerlink · Les données manquantes restent inconnues. Aucune ouverture effective attribuée sans relation fiable.")+'</div>';
 }
 function openDetail(id){
   const r=rows.find(x=>String(x.brokerlink_appointment_id)===String(id));if(!r)return;
   const f=feedbackOf(r),fields=[["Identifiant",id],["Rendez-vous",fmt(r.appointment_date)+" "+(r.appointment_time||"")],["Pris le",r.booked_at||r.booked_date],["Téléprospecteur",person(r.caller_employee_id)],["Conseiller",r.counselor_name||person(r.counselor_employee_id)],["Campagne",r.campaign],["Type",r.appointment_type],["Statut",STATUS[r.status_value]],...Object.entries(f).map(([k,v])=>[k,label(v)])];
   let dlg=document.getElementById("blDialog");if(!dlg){dlg=document.createElement("dialog");dlg.id="blDialog";dlg.className="cc-bl bl-dialog";document.body.append(dlg)}
   dlg.innerHTML='<header><h2>Détail du rendez-vous</h2><button data-dialog-close>Fermer</button></header><div class="bl-detail">'+fields.map(([k,v])=>'<div><small>'+esc(k)+'</small><b>'+esc(v||"—")+'</b></div>').join("")+'</div>'+
    '<h3>Investigation qualité</h3>'+note("Sélectionnez deux cas représentatifs et un cas de comparaison, puis vérifiez les écoutes disponibles dans Qualité & coaching. Une baisse seule ne confirme aucune lacune.")+
    (window.crmCanPage?.("quality")?'<button data-quality>Ouvrir les écoutes qualité</button><button data-problems>Voir les problématiques</button>':"")+
    (window.crmCanPage?.("formationAgenda")?'<button data-training>Agenda des formations</button>':"")+(window.crmCanPage?.("quests")?'<button data-quests>Journal de quêtes</button>':"")+(window.crmCanPage?.("tasks")?'<button data-tasks>Suivi des tâches</button>':"")+
    (window.ccOpenTaskCreateForAppointment?'<button data-task>Préparer une action qualité</button>':"")+
    note("Après confirmation, utilisez les groupes de lacunes et formations existants. Le contrôle de comportement et l’évolution KPI restent distincts.");
   dlg.onclick=e=>{if(e.target.closest("[data-dialog-close]"))dlg.close();if(e.target.closest("[data-quality]")){dlg.close();window.go?.("quality");window.activateQualityTab?.("listens")}if(e.target.closest("[data-problems]")){dlg.close();window.go?.("quality");window.activateQualityTab?.("problems")}if(e.target.closest("[data-training]")){dlg.close();window.go?.("formationAgenda")}if(e.target.closest("[data-quests]")){dlg.close();window.go?.("quests")}if(e.target.closest("[data-tasks]")){dlg.close();window.go?.("tasks")}if(e.target.closest("[data-task]")){dlg.close();window.ccOpenTaskCreateForAppointment?.({id,metric:drill?METRICS[drill].label:label(f.motif)||"Rendez-vous"})}};
   dlg.showModal();
 }
 root.addEventListener("submit",e=>{if(e.target.id!=="blPeriod")return;e.preventDefault();const f=new FormData(e.target);from=f.get("from");to=f.get("to");dateType=f.get("type");focus=to;filters={};pair=null;drill="";load()});
 root.addEventListener("click",async e=>{
   const b=e.target.closest("[data-act]");if(!b)return;const d=b.dataset,a=d.act;
   if(a==="period"){const panel=root.querySelector("#blFilters");panel.open=true;panel.scrollIntoView({block:"nearest"});panel.querySelector("input")?.focus();return}
   if(a==="tab"){tab=d.tab;page=0;pair=null;drill="";delete filters.week;delete filters.unassigned}
   if(a==="reset"){filters={};pair=null;drill="";selected=[];page=0}
   if(a==="drill"){tab="journal";drill=d.key;pair=null;page=0}
   if(a==="outcome"){drill=d.key;tab="journal";page=0;pair=null;}
   if(a==="failureMotif"){filters.motif=[d.value];filters.failure=["yes"];tab="journal";drill="";pair=null;page=0;}
   if(a==="clearDrill"){drill="";delete filters.week;page=0}
   if(a==="cell"){pair=[d.a,d.b];drill=metric==="motif"?"booked":metric;if(metric==="motif"&&crossMotif)filters.motif=[crossMotif];tab="journal";page=0}
   if(a==="distribution"){filters[d.field]=[d.value];tab="journal";drill="";pair=null;page=0}
   if(a==="week"){tab="journal";drill=d.key;pair=null;page=0;filters.week=d.week}
   if(a==="individualJournal"){filters[mode==="counselor_employee_id"&&d.id.startsWith("external:")?"externalCounselor":mode]=[d.id];tab="journal";drill="";page=0}
   if(a==="sample"){const id=String(d.id);investigation=investigation.includes(id)?investigation.filter(x=>x!==id):investigation.length<3?[...investigation,id]:investigation;render();return}
   if(a==="clearInvestigation"){investigation=[];render();return}
   if(a==="investigate"){if(investigation.length>=3)window.ccOpenTaskCreateForAppointment?.({id:investigation.join(", "),metric:"Vérification de trois cas"});else{error="Sélectionnez deux cas et un cas de comparaison.";render()}return}
   if(a==="profile"){window.crmOpenEmployeeProfile?.(d.id,"attendance");return}
   if(a==="detail"){openDetail(d.id);return}
   if(a==="prev")page=Math.max(0,page-1);
   if(a==="next")page++;
   if(a==="agendaJournal"){tab="journal";page=0}
   if(a==="unassigned"){filters.unassigned=["yes"];tab="journal";page=0}
   if(a==="compare"){if(compareBusy)return;compareBusy=true;render();try{const days=(Date.parse(to)-Date.parse(from))/86400000+1;previous=await fetchRange(shift(from,-days),shift(from,-1),dateType)}catch{error="Comparaison indisponible."}finally{compareBusy=false;render()}return}
   render();
 });
 root.addEventListener("change",e=>{const t=e.target;if(t.dataset.filter){filters[t.dataset.filter]=[...t.selectedOptions].map(o=>o.value).filter(Boolean);page=0;pair=null;render();return}
   const c=t.dataset.control;if(!c)return;
   if(c==="mode"){mode=t.value;selected=[]}if(c==="people")selected=[...t.selectedOptions].map(o=>o.value);
   if(c==="metric"){metric=t.value;crossMotif=listValues("motif",true)[0]||""}if(c==="crossMotif")crossMotif=t.value;if(c==="agenda")agenda=t.value;if(c==="focus")focus=t.value;if(c==="group")group=t.value;if(c==="sort")sort=t.value;page=0;render();
 });
 root.addEventListener("keydown",e=>{if((e.key==="Enter"||e.key===" ")&&e.target.matches("circle[data-act]")){e.preventDefault();e.target.dispatchEvent(new MouseEvent("click",{bubbles:true}))}});
 root.addEventListener("input",e=>{if(e.target.id==="blSearch"){const pos=e.target.selectionStart;filters.search=e.target.value;page=0;render();const input=root.querySelector("#blSearch");input?.focus();input?.setSelectionRange(pos,pos)}});
 window.ccOpenBrokerlinkForEmployee=id=>{if(!can())return;filters={};tab="individual";const p=people().find(x=>String(x.id)===String(id));mode=p?.occupation==="conseiller"?"counselor_employee_id":"caller_employee_id";selected=[String(id)];window.go?.("appointments");render()};
 window.addEventListener("cc:crm-cloud-ready",()=>{if(root.classList.contains("active")&&!busy)load()});
 new MutationObserver(()=>{if(root.classList.contains("active")){if(loaded!==[from,to,dateType].join("|")&&!busy)load();else render()}}).observe(root,{attributes:true,attributeFilter:["class"]});
}
