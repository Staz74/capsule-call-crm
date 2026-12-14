(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccTaskRecurrence=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  function dateRangeFrom(start,end,rule){
    const values=[];let day=new Date(`${start}T12:00:00Z`),last=new Date(`${end}T12:00:00Z`),guard=0;
    const weekdays=Array.isArray(rule.weekdays)?rule.weekdays.map(Number):[1,2,3,4,5];
    while(day<=last&&guard++<370){
      const iso=day.toISOString().slice(0,10),weekday=day.getUTCDay();
      const origin=new Date(`${start}T12:00:00Z`);
      const offset=(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),day.getUTCDate())-Date.UTC(origin.getUTCFullYear(),origin.getUTCMonth(),origin.getUTCDate()))/86400000;
      let due=false;
      if(rule.frequency==="daily")due=weekdays.includes(weekday);
      else if(rule.frequency==="weekly")due=weekdays.includes(weekday);
      else if(rule.frequency==="monthly")due=day.getUTCDate()===Math.min(Math.max(1,Number(rule.month_day)||1),new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()+1,0)).getUTCDate());
      if(due&&(offset>0||rule.includeStart))values.push(iso);
      day.setUTCDate(day.getUTCDate()+1);
    }
    return values;
  }
  function missingDates(dates,existingOccurrences){
    const existing=new Set((existingOccurrences||[]).map(item=>typeof item==="string"?item:item?.due_at).filter(Boolean));
    return (dates||[]).filter(due=>!existing.has(due));
  }
  return {dateRangeFrom,missingDates};
});
