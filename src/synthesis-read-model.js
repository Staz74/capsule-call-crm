(() => {
  "use strict";
  const normalize = value => String(value??"").toLocaleLowerCase("fr").normalize("NFD")
    .replace(/[\u0300-\u036f]/g,"").replace(/\s+/g," ").trim();
  function text(value) {
    if(value==null)return "";
    if(typeof value==="string"||typeof value==="number"||typeof value==="boolean")return String(value).trim();
    if(Array.isArray(value))return value.map(text).filter(Boolean).join(" · ");
    if(typeof value==="object")return Object.entries(value).map(([key,v])=>{
      const content=text(v);return content?key+" : "+content:"";
    }).filter(Boolean).join(" · ");
    return "";
  }
  function label(value,fallback="Observation") {
    if(value&&typeof value==="object"&&!Array.isArray(value))
      return text(value.title||value.label||value.name||value.category||value.text)||text(value)||fallback;
    return text(value)||fallback;
  }
  const priority = count => count>=6?"high":count>=3?"medium":"low";
  const aliases = {
    "respect du script":"Trame LPP et proposition","argumentation":"Traitement des objections",
    "ecoute active":"Écoute et relation client","qualification":"Prise de rendez-vous",
    "procedures":"Saisie dans Brokerlink"
  };
  function classify(item,catalog) {
    const topic=item.topic||"Observation";
    if(item.source==="Écoute qualité"){
      const match=catalog.find(([,labels])=>labels.some(v=>normalize(v)===normalize(topic)));
      return match?.[0]||aliases[normalize(topic)]||"Autre";
    }
    return item.source==="Coaching"?"Coaching":"Compte rendu";
  }
  function build(data,catalog=[],names=null,from="",to="") {
    const employees=(data.employees||[]).filter(e=>!e.archivedAt);
    const nameOf=e=>e.name||e.displayName||[e.firstName,e.lastName].filter(Boolean).join(" ")||"";
    const selected=names===null?employees:employees.filter(e=>names.includes(nameOf(e)));
    const matches=(date)=>{const d=String(date||"").slice(0,10);return (!from||d>=from)&&(!to||d<=to)};
    const find=x=>x.employeeId!=null&&String(x.employeeId)!==""
      ?selected.find(e=>String(e.id)===String(x.employeeId))
      :selected.find(e=>nameOf(e)&&normalize(nameOf(e))===normalize(x.employee));
    const all=[];
    (data.qualityHistory||[]).forEach((x,i)=>{
      const e=find(x);if(!e||normalize(label(x.category,""))==="pas besoin de formation")return;
      if(String(x.trainingSessionId??"").trim()&&normalize(x.qualityOutcome)==="acquired")return;
      const key="quality:"+String(x.id??i),topic=label(x.category,label(x.notes,"Observation d’écoute").slice(0,100));
      all.push({id:key,key,source:"Écoute qualité",date:x.date,employee:nameOf(e),employeeId:String(e.id),
        topic,title:topic,text:text(x.notes)||"Aucune observation saisie.",meta:"Évaluateur : "+(text(x.evaluator)||"—")});
    });
    (data.coachingHistory||[]).forEach((x,i)=>{
      const e=find(x);if(!e)return;
      const key="coaching:"+String(x.id??i),topic=label(x.category,label(x.objective,"Observation de coaching"));
      all.push({id:key,key,source:"Coaching",date:x.date,employee:nameOf(e),employeeId:String(e.id),topic,title:topic,
        text:[x.objective&&"Objectif : "+text(x.objective),x.content&&"Contenu : "+text(x.content),x.result&&"Résultat : "+text(x.result)].filter(Boolean).join("\n")||"Aucun détail saisi.",
        meta:"Coach : "+(text(x.coach)||"—")});
    });
    function reports(rows,source,actionPrefix){
      (rows||[]).forEach((x,i)=>{
        const searchable=normalize(JSON.stringify(x)),matched=selected.filter(e=>nameOf(e)&&searchable.includes(normalize(nameOf(e))));
        const topic=label(x.theme||x.category||x.title||x.summary,source);
        const content=[text(x.summary),x.issues&&"Points abordés : "+text(x.issues),x.actions&&"Actions : "+text(x.actions),
          x.decisions&&"Décisions : "+text(x.decisions),text(x.notes)].filter(Boolean).join("\n")||"Aucun résumé saisi.";
        for(const e of matched){
          const id=String(x.id??i);
          all.push({id:source.toLocaleLowerCase("fr")+":"+id+":"+e.id,key:actionPrefix+":"+id,source,date:x.date,employee:nameOf(e),employeeId:String(e.id),
            topic,title:label(x.title,topic),text:content,meta:"Rédigé par : "+(text(x.owner)||"—")});
        }
      });
    }
    reports(data.reports,"Rapport","Rapport / réunion");reports(data.meetings,"Réunion","Meeting");
    const archive=Array.isArray(data.trainingObservationArchive)?data.trainingObservationArchive:[];
    const archivedIds=new Set(archive.map(x=>String(x.observationId||x.id||"")));
    const byId=new Map(all.map(x=>[x.id,x]));
    const archived=archive.map(entry=>{
      const id=String(entry.observationId||entry.id||""),snapshot=entry.observation,original=byId.get(id);
      const x=snapshot?{...original,...snapshot,id,key:original?.key||id,topic:label(snapshot.topic,original?.topic||"Observation"),
        title:label(snapshot.topic,original?.title||"Observation"),text:text(snapshot.text)||original?.text||"",
        employeeId:String(snapshot.employeeId||original?.employeeId||""),employee:label(snapshot.employee,original?.employee||"Collaborateur")}:original;
      if(!x)return names===null&&id?{id,key:id,source:"Observation archivée",topic:"Observation archivée",
        title:"Observation archivée",employee:"Collaborateur non renseigné",employeeId:"",date:"",
        text:"Le détail de la source n’est pas disponible.",archiveReason:entry.reason,trainingTitle:text(entry.trainingTitle),
        archiveLabel:entry.reason==="formation"?"Traité en formation · "+(text(entry.trainingTitle)||"Formation"):"Avant la remise à zéro"}:null;
      if(names!==null&&!names.includes(x.employee))return null;
      const trainingTitle=text(entry.trainingTitle);
      return {...x,archiveReason:entry.reason,trainingTitle,
        archiveLabel:entry.reason==="formation"?"Traité en formation · "+(trainingTitle||"Formation"):"Avant la remise à zéro"};
    }).filter(Boolean).filter(x=>matches(x.date));
    const unarchived=all.filter(x=>!archivedIds.has(x.id)&&matches(x.date));
    const active=data.trainingObservationArchiveInitialized===true?unarchived:[];
    const pending=data.trainingObservationArchiveInitialized===true?[]:unarchived;
    const groups=new Map(),order=[...catalog.map(([title])=>normalize(title)),"coaching","compte rendu","autre"];
    for(const item of active){
      const title=classify(item,catalog),key=normalize(title),topicKey=normalize(item.topic);
      if(!groups.has(key))groups.set(key,{key,title,items:[],topics:new Map(),employeeIds:new Set()});
      const g=groups.get(key);g.items.push(item);if(item.employeeId)g.employeeIds.add(item.employeeId);
      if(!g.topics.has(topicKey))g.topics.set(topicKey,{key:topicKey,title:item.topic,items:[]});
      g.topics.get(topicKey).items.push(item);
    }
    const suggested=[...groups.values()].map(g=>({...g,priority:priority(g.items.length),
      employeeCount:g.employeeIds.size,topics:[...g.topics.values()].map(t=>({...t,priority:priority(t.items.length)}))
        .sort((a,b)=>b.items.length-a.items.length||a.title.localeCompare(b.title,"fr"))}));
    suggested.sort((a,b)=>(order.indexOf(a.key)<0?999:order.indexOf(a.key))-(order.indexOf(b.key)<0?999:order.indexOf(b.key))
      ||b.items.length-a.items.length||a.title.localeCompare(b.title,"fr"));
    const custom=(data.trainingThemes||[]).map(t=>{
      const ids=new Set((t.observationIds||[]).map(String)),employeeIds=(t.employeeIds||[]).map(String);
      const items=active.filter(x=>ids.has(x.id));
      return {key:"custom:"+String(t.id),title:label(t.title,"Thème de formation"),details:text(t.details),
        priority:["high","medium","low"].includes(t.priority)?t.priority:"medium",
        employeeCount:new Set(employeeIds).size,employeeNames:employeeIds.map(id=>employees.find(e=>String(e.id)===id)).filter(Boolean).map(nameOf),
        items,custom:true,topics:[]};
    }).filter(g=>names===null||g.items.length);
    return {active,archived,pending,groups:[...suggested,...custom]};
  }
  window.CcSynthesisReadModel={build,normalize,text,priority};
})();
