(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.ccOccupationalTrack=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const labels={teleprospection:'Téléprospection',conseiller:'Conseiller'};
  const valid=value=>Object.hasOwn(labels,value)?value:null;
  const label=value=>labels[valid(value)]||'À préciser';
  function inherit(candidate,campaign){return valid(campaign?.occupation)||valid(candidate?.occupation);}
  function activityState({activityStarted,coverageComplete,eligibleCount,minEligible}){
    if(activityStarted===false)return 'En attente d’activité conseiller';
    if(activityStarted!==true||coverageComplete!==true||!Number.isFinite(eligibleCount)||
      !Number.isFinite(minEligible)||minEligible<=0||eligibleCount<minEligible)return 'Données insuffisantes';
    return 'Disponible';
  }
  // A validated threshold and comparable, sufficiently covered work periods are required.
  function validDay(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const d=new Date(value+'T00:00:00Z');
    return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
  }
  function mayEvaluateDecline({occupation,started,tenureValidated,integrationDate,periodStart,applicableTarget,workedDays,comparable,coverageComplete,eligibleCount,previousEligibleCount,thresholds}){
    return !!valid(occupation)&&started===true&&tenureValidated===true&&validDay(integrationDate)&&validDay(periodStart)&&
      integrationDate<=periodStart&&Number.isFinite(applicableTarget)&&applicableTarget>0&&Number.isFinite(workedDays)&&workedDays>0&&
      comparable===true&&coverageComplete===true&&thresholds?.approved===true&&
      Number.isFinite(thresholds.minDropPoints)&&thresholds.minDropPoints>0&&thresholds.minDropPoints<=100&&
      Number.isFinite(thresholds.minEligible)&&thresholds.minEligible>0&&
      Number.isFinite(thresholds.minWorkedDays)&&thresholds.minWorkedDays>0&&workedDays>=thresholds.minWorkedDays&&
      Number.isFinite(eligibleCount)&&Number.isFinite(previousEligibleCount)&&
      eligibleCount>=thresholds.minEligible&&previousEligibleCount>=thresholds.minEligible;
  }
  function evaluateDecline(input){
    if(!mayEvaluateDecline(input)||!Number.isFinite(input.currentRate)||!Number.isFinite(input.previousRate)||
      input.currentRate<0||input.currentRate>100||input.previousRate<0||input.previousRate>100)return 'insufficient';
    return input.previousRate-input.currentRate>=input.thresholds.minDropPoints?'decline':'stable';
  }
  function attributedTrack(row){
    const source=row?.feedback_details?.source??row?.source;
    if(source==='partenaire')return 'partner';
    if(source==='interne'&&row?.counselor_employee_id!=null)return 'internal';
    return 'unknown';
  }
  // Stable source IDs are mandatory. Rescheduled rows without a shared ID stay unresolved.
  function uniqueAppointments(rows){
    const byId=new Map(),unknown=[];
    for(const row of rows||[]){
      if(!row?.brokerlink_appointment_id){unknown.push(row);continue;}
      const key=String(row.brokerlink_appointment_id),old=byId.get(key);
      if(!old||String(row.synced_at||'')>String(old.synced_at||''))byId.set(key,row);
    }
    return {rows:[...byId.values()],unidentified:unknown};
  }
  return {labels,valid,label,inherit,activityState,mayEvaluateDecline,evaluateDecline,attributedTrack,uniqueAppointments};
});
