(() => {
  const esc=(value)=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const amount=value=>value==null?"—":Math.round(Number(value)||0).toLocaleString("fr-FR")+" Ar";
  const monthNow=()=>{const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")};
  const monthLabel=value=>new Date(value+"-01T12:00:00").toLocaleDateString("fr-FR",{month:"long",year:"numeric"});
  const tiers=[
    {name:"CHALLENGER",min:20,coefficient:1,color:"#85d9f5",dark:"#145273",glow:"#72e5ff",icon:"challenger",image:"/assets/ranks/challenger.webp"},
    {name:"MASTER",min:15,coefficient:.9,color:"#dcadff",dark:"#4a1676",glow:"#d084ff",icon:"master",image:"/assets/ranks/master.webp"},
    {name:"DIAMOND",min:10,coefficient:.75,color:"#9fd9ff",dark:"#1b2f7a",glow:"#74c6ff",icon:"diamond",image:"/assets/ranks/diamond.png"},
    {name:"GOLD",min:5,coefficient:.5,color:"#f6d27a",dark:"#6e4a12",glow:"#f2c14e",icon:"gold",image:"/assets/ranks/gold.png"},
    {name:"IRON",min:0,coefficient:.25,color:"#b9c2d9",dark:"#262120",glow:"#c9a27e",icon:"iron",image:"/assets/ranks/iron.webp"}
  ];
  let currentProfile=null,requestNumber=0,accessMonitor=null,accessVisibilityBound=false,accessCheckRunning=false;
  const personFirst=name=>String(name||"").trim().split(/\s+/)[0]||"";

  function crest(rank,size=78){
    const tier=tiers.find(item=>item.name===rank?.name)||tiers[4];
    return '<img class="rank-crest" src="'+tier.image+'" width="'+size+'" height="'+size+'" alt="" aria-hidden="true" decoding="async">';
  }

  function portalShell(profile){
    let host=document.getElementById("crmSalaryPortal");
    if(host)return host;
    host=document.createElement("div");host.id="crmSalaryPortal";host.className="salary-stage";
    host.innerHTML='<header class="salary-header"><div class="salary-header-title"><div class="salary-eyebrow"><span aria-hidden="true">✿</span> CAPSULE CALL · ESPACE PERSONNEL</div><h1>Mon salaire</h1><div class="salary-month" id="salaryMonthLabel">Rémunération mensuelle</div></div><div class="salary-header-actions"><div class="salary-select-wrap"><label for="salaryMonth">Période</label><select id="salaryMonth"></select></div><div class="salary-user"><span id="salaryUserTag"></span></div><button type="button" id="salaryLogout">Déconnexion</button></div></header><main class="salary-layout"><section class="salary-left"><div id="salaryNotice" class="salary-notice" aria-live="polite"></div><section class="salary-card salary-pay-card" id="salaryPay" aria-label="Estimation du salaire"></section><div class="salary-stats" id="salaryStats"></div><div class="salary-detail-grid"><section class="salary-card salary-maluses-card salary-bonuses-card"><div class="salary-section-heading"><h2>Bonus du mois</h2></div><div id="salaryBonuses" class="salary-maluses-list"></div></section><section class="salary-card salary-maluses-card"><div class="salary-section-heading"><h2>Malus du mois</h2><div class="salary-tip"><button type="button" aria-label="Comment sont calculés les malus">?</button><div class="salary-tipbox" id="salaryTip"></div></div></div><div id="salaryMaluses" class="salary-maluses-list"></div></section></div></section><aside class="salary-card salary-rank-card" aria-label="Progression des paliers"><div id="salaryRank"></div><div class="salary-rank-ladder" id="salaryRankLadder"></div><div class="salary-rank-footer" id="salaryRankFooter"></div></aside></main><footer class="salary-footer">Estimation fondée sur les paramètres du CRM et les données de ta fiche. Le montant définitif reste confirmé par l’administration.</footer>';
    document.body.appendChild(host);
    const picker=host.querySelector("#salaryMonth"),now=monthNow();
    for(let offset=0;offset<12;offset++){const date=new Date();date.setDate(1);date.setMonth(date.getMonth()-offset);const value=date.getFullYear()+"-"+String(date.getMonth()+1).padStart(2,"0");const option=document.createElement("option");option.value=value;option.textContent=monthLabel(value);picker.append(option)}
    picker.value=now;picker.addEventListener("change",load);
    host.querySelector("#salaryLogout").addEventListener("click",()=>window.crmCallerLogout?.());

    return host;
  }
  function spawnPetals(host){
    const layer=host.querySelector(".salary-petals");
    if(!layer||window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)return;
    for(let i=0;i<20;i++){const petal=document.createElement("i");petal.className="salary-petal";petal.style.left=(Math.random()*100)+"%";petal.style.animationDelay=(-Math.random()*16)+"s";petal.style.animationDuration=(12+Math.random()*10)+"s";petal.style.opacity=(.34+Math.random()*.5).toFixed(2);petal.style.transform="scale("+(0.65+Math.random()*.75)+")";layer.append(petal)}
  }

  async function load(){
    const host=portalShell(currentProfile),notice=host.querySelector("#salaryNotice"),version=++requestNumber,month=host.querySelector("#salaryMonth").value||monthNow();
    notice.textContent="Chargement de l’estimation…";notice.className="salary-notice loading";
    host.classList.remove("salary-entered");
    host.querySelectorAll("#salaryPay,#salaryStats,#salaryBonuses,#salaryMaluses,#salaryRank,#salaryRankLadder,#salaryRankFooter,#salaryTip").forEach(el=>el.replaceChildren());
    host.querySelector("#salaryMonthLabel").textContent=monthLabel(month);
    let data,error;
    try { ({data,error}=await window.crmSupabase.functions.invoke("my-salary",{body:{month}})); } catch { error={}; }
    if(version!==requestNumber)return;
    if(error||data?.error){
      const message=data?.error||"Impossible de charger l’estimation pour le moment.";
      notice.textContent=message;notice.classList.add("error");
      if(!error?.context?.status&&!error?.status){const retry=document.createElement("button");retry.type="button";retry.textContent="Réessayer";retry.addEventListener("click",load,{once:true});notice.append(" ",retry)}
      const status=error?.context?.status||error?.status;
      if(status===401||status===403||/accès réservé au compte collaborateur actif|fiche collaborateur liée à ce compte est introuvable/i.test(message)){
        notice.textContent="Cet accès Mon Salaire n’est plus actif. Fermeture de la session…";
        setTimeout(()=>window.crmCallerLogout?.(),500);
      }
      return;
    }
    notice.className="salary-notice";
    host.querySelector("#salaryMonthLabel").textContent=monthLabel(data.month);
    render(data,host);host.classList.add("salary-entered");
  }

  async function checkCallerAccess(){
    if(accessCheckRunning||!currentProfile)return;
    accessCheckRunning=true;
    try{
      const {data,error}=await window.crmSupabase.functions.invoke("manage-accounts",{body:{action:"check-caller-access"}});
      if(error||data?.error){
        const status=error?.context?.status||error?.status;
        const message=data?.error||"";
        if(status===401||status===403||/n’est plus actif/i.test(message)){
          const notice=document.querySelector("#salaryNotice");
          if(notice)notice.textContent="Cet accès Mon Salaire n’est plus actif. Fermeture de la session…";
          if(accessMonitor){clearInterval(accessMonitor);accessMonitor=null}
          setTimeout(()=>window.crmCallerLogout?.(),500);
        }
      }
    }catch(error){console.warn("Vérification de l’accès Mon Salaire impossible.",error)}
    finally{accessCheckRunning=false}
  }
  function stats(data){
    const rdv=data.appointmentsToday==null?"—":data.appointmentsToday+" / "+data.appointmentTarget;
    const tardies=data.demoMode||data.hasAttendanceData?String(data.lateCount):"—";
    const attendance=data.attendancePercent==null?"—":data.attendancePercent+" %";
    const openings=data.payPolicyVersion?(data.openingsTotal==null?"—":String(data.openingsTotal)):(data.openingsRemaining==null?"—":String(data.openingsRemaining));
    const openingMeta=data.nextRank?"jusqu’à "+data.nextRank.name:data.rank?"Rang maximum":"Données en attente";
    return [['RDV aujourd’hui',rdv,'rdv'],['Retards du mois',tardies,'late'],['Assiduité',attendance,'attendance'],[data.payPolicyVersion?'Signatures confirmées':'Ouvertures restantes',openings,'openings',data.payPolicyVersion?'':openingMeta]].map(([label,value,kind,meta])=>'<article class="salary-stat"><div>'+label+'</div><strong class="serif '+kind+'">'+value+'</strong>'+(meta?'<small>'+esc(meta)+'</small>':'')+'</article>').join("");
  }
  function salaryTip(config){
    return '<b>Bonus rendez-vous</b><br>+'+amount(config.rdvBonusPerExtra)+' par rendez-vous au-delà de l’objectif ('+config.rdvTarget+' / jour)<br><b>Malus rendez-vous · objectif '+config.rdvTarget+' / jour</b><br>2 RDV : −'+amount(config.rdv2)+' · 1 RDV : −'+amount(config.rdv1)+' · 0 RDV : −'+amount(config.rdv0)+'<br><b>Rendez-vous non valable</b><br>−'+amount(config.invalidAppointment)+' par rendez-vous signalé après écoute<br><b>Retards</b><br>0–10 min : −'+amount(config.lateGreen)+' · 11–30 min : −'+amount(config.lateOrange)+' · +30 min : −'+amount(config.lateRed)+'<br><b>Absences</b><br>Demi-journée : −'+amount(config.absenceHalf)+' · Journée : −'+amount(config.absenceFull);
  }
  function renderPay(data){
    if(data.payPolicyVersion){
      const periods=(data.fixedPeriods||[]).map(p=>'<p>'+esc(p.from)+' – '+esc(p.to)+' · '+amount(p.amount)+' / mois</p>').join("");
      return '<div class="salary-pay-label">Estimation de rémunération</div><div class="salary-pay-value serif">'+(data.currentRankEstimate==null?"Calcul incomplet":amount(data.currentRankEstimate))+'</div>'+
        '<div class="salary-pay-meta">Fixe proratisé + primes progressives − retenues validées.</div>'+
        '<section class="salary-calc-block"><div class="salary-calc-title">Détail du fixe</div>'+periods+
        '<p>Fixe du mois : '+amount(data.baseSalary)+'</p><p>Prime signatures : '+amount(data.signatureBonus)+'</p>'+
        '<p>Prime rendez-vous : '+amount(data.productionBonuses)+'</p><p>Retenues : '+amount(data.totalDeductions)+'</p>'+
        '<p>Régularisations : '+amount(data.manualAdjustments||0)+'</p>'+(data.legacyCommission?'<p>Commission antérieure : '+amount(data.legacyCommission)+'</p>':"")+'</section>';
    }
    const adjustedBase=data.salaryAfterMaluses??data.baseSalary??null;
    const currentSalary=data.currentRankEstimate;
    const salaryLabel=currentSalary==null?"En attente des données de rang":amount(currentSalary);
    const bonus=Number(data.totalBonuses)||0,malus=Number(data.totalDeductions)||0;
    const legacyFixed=Number(data.legacyFixedProrata)||0,legacyDays=Number(data.legacyFixedDays)||0;
    const legacyCommission=Number(data.legacyCommission)||0;
    const coefficient=data.rank?.coefficient;
    const rankName=data.rank?.name||"Rang en attente";
    const prorataNote=data.isNovember2026Prorata?'<div class="salary-proration-note">Base du nouveau régime à partir du 10 novembre : '+amount(data.baseSalary)+'. Dès décembre, la base mensuelle complète sera de '+amount(data.fullMonthBaseSalary)+'. Le fixe de l’ancien régime est ajouté séparément pour les autonomes employés du 1er au 9 novembre.</div>':"";
    const baseAdjustments='<div class="salary-calc-base"><div><span>Base du mois</span><b>'+amount(data.baseSalary)+'</b></div><i>+</i><div><span>Bonus</span><b class="bonus">'+amount(bonus)+'</b></div><i>−</i><div><span>Malus</span><b class="malus">'+amount(malus)+'</b></div><i>=</i><div class="adjusted"><span>Base après bonus et malus</span><b>'+amount(adjustedBase)+'</b></div></div>';
    const additions=(legacyFixed>0?'<b>+ '+amount(legacyFixed)+' de fixe proratisé</b>':"")+(legacyCommission>0?'<b>+ '+amount(legacyCommission)+' de commission due</b>':"");
    const equation=coefficient==null||currentSalary==null?'<div class="salary-calc-equation waiting">Base ajustée × coefficient du rang + régularisations éventuelles = salaire estimé</div>':'<div class="salary-calc-equation"><span>'+amount(adjustedBase)+'</span><b>× '+Number(coefficient).toLocaleString("fr-FR",{minimumFractionDigits:2})+' · '+esc(rankName)+'</b>'+additions+'<b class="equals">= '+amount(currentSalary)+'</b></div>';
    const legacyLine=legacyFixed>0?'<div class="salary-legacy-fixed"><span>Ancien fixe · 1er au 9 novembre ('+legacyDays+' jour'+(legacyDays===1?"":"s")+' en autonomie)</span><b>+ '+amount(legacyFixed)+'</b><small>100 € / 30 jours × '+legacyDays+' × 4 973,69 Ar</small></div>':"";
    const commissionLine=legacyCommission>0?'<div class="salary-commission-adjustment"><span>Commission d’un ancien contrat à régulariser</span><b>+ '+amount(legacyCommission)+'</b></div>':"";
    const ranks=tiers.slice().reverse().map(tier=>{
      const current=tier.name===data.rank?.name,next=tier.name===data.nextRank?.name;
      const estimate=adjustedBase==null?"—":amount(Math.round(Number(adjustedBase)*tier.coefficient)+legacyFixed+legacyCommission);
      return '<div class="salary-rank-compare '+(current?"current ":"")+(next?"next":"")+'"><b>'+esc(tier.name)+'</b><strong>'+estimate+'</strong><small>× '+Number(tier.coefficient).toLocaleString("fr-FR",{minimumFractionDigits:2})+'</small>'+(current?'<em>Ton palier</em>':next?'<em>Palier suivant</em>':"")+'</div>';
    }).join("");
    const nextMessage=data.nextRank?'<div class="salary-next-explainer">Il te reste <b>'+Number(data.openingsRemaining||0)+' ouverture'+(Number(data.openingsRemaining)===1?'':'s')+'</b> pour atteindre <b>'+esc(data.nextRank.name)+'</b>. À base ajustée identique, ton estimation serait de <b>'+amount(data.nextRankEstimate)+'</b>.</div>':data.rank?'<div class="salary-next-explainer">Tu as atteint le rang maximum.</div>':'<div class="salary-next-explainer">Ton rang sera calculé dès réception des signatures confirmées.</div>';
    const additionsLabel=(legacyFixed>0?" + prorata ancien fixe":"")+(legacyCommission>0?" + commission due":"");
    return '<div class="salary-pay-label">'+(data.salaryStatus==="closed"?"Salaire définitif clôturé":"Ton salaire estimé après calcul")+'</div><div class="salary-pay-value serif">'+salaryLabel+'</div><div class="salary-pay-meta">Calcul : (base + bonus − malus) × coefficient de ton rang'+(data.salaryIsFinal?" · période clôturée":" · estimation")+'.</div>'+prorataNote+'<section class="salary-calc-block"><div class="salary-calc-title">La règle qui calcule ton salaire</div>'+baseAdjustments+equation+legacyLine+commissionLine+'<p>(Base + bonus − malus) × coefficient de ton rang'+additionsLabel+' = salaire estimé</p></section><section class="salary-rank-comparison"><div class="salary-rank-comparison-head"><b>Ce que donne chaque palier</b><span>Base ajustée : '+amount(adjustedBase)+(legacyFixed>0?" + fixe proratisé : "+amount(legacyFixed):"")+(legacyCommission>0?" + commission due : "+amount(legacyCommission):"")+'</span></div><div class="salary-rank-compare-grid">'+ranks+'</div>'+nextMessage+'</section>';
  }
  const capitalize=value=>String(value||"").toLowerCase().replace(/^./,s=>s.toUpperCase());
  function renderBonuses(data){
    const host=document.getElementById("salaryBonuses");
    if(!data.bonuses?.length){host.innerHTML='<div class="salary-empty">Aucun bonus enregistré pour ce mois.</div>';return}
    host.innerHTML=data.bonuses.map(item=>'<div class="salary-malus-row salary-bonus-row"><span class="salary-malus-date">'+esc(item.label||"—")+'</span><span class="salary-malus-copy">'+esc(item.detail)+'</span><b>+ '+amount(item.amount)+'</b></div>').join("");
  }
  function renderMaluses(data){
    const host=document.getElementById("salaryMaluses");
    if(!data.maluses?.length){host.innerHTML='<div class="salary-empty">Aucun malus enregistré pour ce mois.</div>';return}
    host.innerHTML=data.maluses.map(item=>{
      const amountText=item.amount>0?"− "+amount(item.amount):(data.demoMode?"0 Ar · paramétré à 0":"0 Ar");
      return '<div class="salary-malus-row '+(item.amount===0?"no-deduction":"")+'"><span class="salary-malus-date">'+esc(item.label||"—")+'</span><span class="salary-malus-copy">'+esc(item.detail)+'</span><b>'+amountText+'</b></div>';
    }).join("");
  }
  function renderRank(data){
    const box=document.getElementById("salaryRank"),ladder=document.getElementById("salaryRankLadder"),footerHost=document.getElementById("salaryRankFooter");
    if(data.payPolicyVersion){
      box.innerHTML='<div class="salary-rank-head"><div class="salary-rank-name">Règle du fixe</div><div class="salary-rank-next">Le fixe dépend des dates de statut et de la validation de direction.</div></div>';
      ladder.innerHTML='<div class="salary-ladder-title">Primes de signatures</div><p>Tranches progressives : 25 000 Ar de 1 à 5, 50 000 de 6 à 10, 100 000 de 11 à 15, 125 000 de 16 à 20, 150 000 de 21 à 25, puis +25 000 Ar par tranche de 5.</p>';
      footerHost.innerHTML="";
      return;
    }
    if(!data.rank){
      box.innerHTML='<div class="salary-rank-head"><div class="salary-rank-medal">'+crest(tiers[4],150)+'</div><div class="salary-rank-name">En attente</div><div class="salary-rank-next">Le rang et son coefficient apparaîtront avec les ouvertures confirmées.</div></div>';
    }else{
      const rankTier=tiers.find(t=>t.name===data.rank.name)||tiers[4];
      const progress=Math.max(0,Math.min(100,Math.round((data.rank.name==="CHALLENGER"?100:(data.openingsRemaining==null?0:((5-data.openingsRemaining)/5*100))))));
      box.innerHTML='<div class="salary-rank-head"><div class="salary-rank-medal">'+crest(data.rank,150)+'</div><div class="salary-rank-name" style="color:'+rankTier.color+'">'+esc(data.rank.name)+'</div><div class="salary-rank-coefficient">Coefficient × '+data.rank.coefficient+'</div><div class="salary-rank-message">'+(data.nextRank?'Encore '+data.openingsRemaining+' ouverture'+(data.openingsRemaining===1?'':'s')+' pour '+capitalize(data.nextRank.name):'Rang maximum atteint')+'</div><div class="salary-rank-progress"><span style="width:'+progress+'%"></span></div><div class="salary-rank-progress-label"><span>'+esc(data.rank.name)+'</span><span>'+(data.nextRank?esc(data.nextRank.name):'MAX')+'</span></div></div>';
    }
    const activeIndex=data.rank?tiers.findIndex(t=>t.name===data.rank.name):-1;
    const bandProgress=data.rank&&data.nextRank?Math.max(0,Math.min(1,(5-(data.openingsRemaining||0))/5)):1;
    const ladderFill=data.rank?Math.round(((4-activeIndex+bandProgress)/4)*100):0;
    ladder.innerHTML='<div class="salary-ladder-title">Paliers du classement</div><div class="salary-ladder-rows" style="--rank-fill:'+ladderFill+'%">'+tiers.map((tier,index)=>{
      const active=tier.name===data.rank?.name,passed=activeIndex>=0&&index>activeIndex;
      return '<div class="salary-tier '+(active?"active ":"")+(passed?"passed":"")+'"><div class="salary-tier-icon">'+crest(tier,76)+'</div><div class="salary-tier-copy"><b style="color:'+tier.color+'">'+capitalize(tier.name)+'</b><small>'+tier.min+(tier.name==="CHALLENGER"?"+":"")+" ouvertures · × "+String(tier.coefficient).replace(".",",")+'</small></div>'+(active?'<span class="salary-tier-check">✓</span>':"")+'</div>';
    }).join("")+'</div>';
    const regularity=data.attendancePercent==null?"—":data.attendancePercent+" %";
    const tenure=data.tenureWeeks==null?"—":data.tenureWeeks+" semaine"+(data.tenureWeeks===1?"":"s");
    const footer='<div class="salary-rank-stat"><div class="salary-round">'+regularity+'</div><div><small>RÉGULARITÉ</small><b>'+regularity+' d’assiduité</b></div></div><div class="salary-rank-stat"><div class="salary-round blue">'+(data.tenureWeeks==null?"—":data.tenureWeeks)+'</div><div><small>ANCIENNETÉ</small><b>'+tenure+'</b></div></div>';
    footerHost.innerHTML=footer;
  }
  function render(data,host){
    const notice=host.querySelector("#salaryNotice");
    if(data.demoMode){notice.innerHTML='<b>EXEMPLE · DONNÉES FICTIVES</b><span>Simulation pour Christelle, non enregistrée dans les historiques. Les montants de malus suivent les valeurs des Paramètres.</span>'+((!data.rdvMalusConfigured||!data.lateMalusConfigured||!data.absenceMalusConfigured)?'<span>Un ou plusieurs montants de malus sont réglés à 0 Ar dans Contrôle & règles.</span>':"");notice.className="salary-notice demo"}
    else if(data.salaryStatus==="closed"){notice.textContent="Rémunération définitive · la période a été clôturée par la Direction.";notice.className="salary-notice complete"}
    else if(data.completeness?.status==="incomplete"){notice.textContent="Estimation incomplète · "+(data.completeness.missing||[]).join(" · ");notice.className="salary-notice partial"}
    else if(data.salaryStatus==="provisional"){notice.textContent="Estimation provisoire · le mois est en cours; le montant peut évoluer avec les rendez-vous et les ouvertures.";notice.className="salary-notice partial"}
    else if(!data.hasKpiData||!data.hasOpeningData){notice.textContent="Estimation partielle · les indicateurs manquants ne sont pas remplacés par zéro.";notice.className="salary-notice partial"}
    else{notice.textContent="Estimation calculée avec les données du mois. Elle devient définitive après clôture par la Direction.";notice.className="salary-notice complete"}
    host.querySelector("#salaryStats").innerHTML=stats(data);
    host.querySelector("#salaryPay").innerHTML=renderPay(data);
    host.querySelector("#salaryMaluses").parentElement.querySelector("#salaryTip").innerHTML=data.payPolicyVersion
      ? '<b>Objectif</b><br>3 RDV valides par jour travaillé. En autonomie, −20 000 Ar par RDV manquant ; +10 000 Ar par RDV supplémentaire. Les refus qualité confirmés sont exclus sans seconde retenue.<br><b>Retards validés</b><br>10 000, 20 000 ou 30 000 Ar selon la durée.'
      : salaryTip(data.configuration);
    renderBonuses(data);renderMaluses(data);renderRank(data);
    host.querySelector(".salary-main-content")?.classList.add("ready");
  }
  window.crmMountSalary=profile=>{
    currentProfile=profile;const host=portalShell(profile);host.querySelector("#salaryUserTag").textContent="@"+(profile.username||"")+" · CALLER";load();
    if(!accessMonitor)accessMonitor=window.setInterval(()=>{if(document.visibilityState==="visible")checkCallerAccess()},30000);
    if(!accessVisibilityBound){document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")checkCallerAccess()});accessVisibilityBound=true}
  };
})();
