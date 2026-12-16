(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccQuestJournalViewModel=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
  function monthRange(monthKey){
    if(!/^\d{4}-\d{2}$/.test(String(monthKey||"")))return null;
    const [year,month]=String(monthKey).split("-").map(Number);
    if(month<1||month>12)return null;
    const start=`${monthKey}-01`,last=new Date(Date.UTC(year,month,0)).getUTCDate();
    return {monthKey,start,end:`${monthKey}-${String(last).padStart(2,"0")}`};
  }
  function measureProgress(measured,target){
    if(measured==null||target==null||measured===""||target==="")return null;
    const value=Number(measured),goal=Number(target);
    if(!Number.isFinite(value)||!Number.isFinite(goal)||value<0||goal<0)return null;
    const rawPct=goal===0?(value===0?100:null):value/goal*100;
    const barPct=goal===0?(value===0?100:0):clamp(rawPct,0,100);
    return {measured:value,target:goal,rawPct,barPct,remaining:Math.max(0,goal-value),difference:goal-value,reached:goal===0?value===0:value>=goal,overTarget:goal===0?value>0:value>goal,zeroTarget:goal===0};
  }
  function periodOptions(rows,currentMonth,maxMonths=36){
    const current=monthRange(currentMonth);if(!current)return [];
    const currentIndex=Number(currentMonth.slice(0,4))*12+Number(currentMonth.slice(5,7))-1;
    const firstAllowed=currentIndex-Math.max(1,Number(maxMonths)||36)+1;
    const months=new Set([currentMonth]);
    for(const row of rows||[]){
      if(row?.objective_kind&&row.objective_kind!=="official")continue;
      const startText=String(row?.period_start||row?.objective_key?.match(/(\d{4}-\d{2})(?:-\d{2})?/ )?.[1]||"");
      if(!/^\d{4}-\d{2}/.test(startText))continue;
      const startMonth=startText.slice(0,7),startRange=monthRange(startMonth);
      if(!startRange)continue;
      let endMonth=String(row?.period_end||current.end).slice(0,7);
      if(!monthRange(endMonth)||endMonth>currentMonth)endMonth=currentMonth;
      if(startMonth>endMonth)continue;
      let startIndex=Number(startMonth.slice(0,4))*12+Number(startMonth.slice(5,7))-1;
      const endIndex=Number(endMonth.slice(0,4))*12+Number(endMonth.slice(5,7))-1;
      startIndex=Math.max(startIndex,firstAllowed);
      for(let index=startIndex;index<=endIndex;index++){
        const y=Math.floor(index/12),m=index%12+1;
        months.add(`${y}-${String(m).padStart(2,"0")}`);
      }
    }
    return [...months].filter(key=>key<=currentMonth).sort((a,b)=>b.localeCompare(a));
  }
  function monthLabel(monthKey,nowMonth){
    const range=monthRange(monthKey);if(!range)return "Période indisponible";
    const label=new Intl.DateTimeFormat("fr-FR",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(`${range.start}T12:00:00Z`));
    return monthKey===nowMonth?`${label} · en cours`:label;
  }
  return {monthRange,measureProgress,periodOptions,monthLabel};
});
