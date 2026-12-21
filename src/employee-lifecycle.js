(function(root,factory){
 const api=factory();
 if(typeof module==="object"&&module.exports)module.exports=api;
 if(root)root.ccEmployeeLifecycle=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
 "use strict";
 function progress(status,stored={}){
  const data=stored&&typeof stored==="object"?stored:{};
  const done=status==="Autonome"?5:["En pause","Sorti"].includes(status)?[0,1,2,3,4].filter(i=>data[i]==="completed").length:[0,1,2,3].filter(i=>i===3&&status==="Débutant"||data[i]==="completed").length;
  return {done,percent:done*20,data};
 }
 function apply(employee,status,stored={}){
  if(!employee||!["En onboarding","Débutant","Autonome","En pause","Sorti"].includes(status))throw Error("Statut invalide");
  const data={...(stored||{})};
  employee.status=status;
  if(status==="Autonome"){data[3]="completed";data[4]="completed";employee.step="Autonomie validée par le responsable";}
  else if(status==="Débutant"){data[3]="completed";delete data[4];employee.step="Entrée en production";}
  else if(status==="En onboarding"){delete data[3];delete data[4];}
  if(["En onboarding","Débutant","Autonome"].includes(status))employee.progress=progress(status,data).percent;
  return data;
 }
 return {progress,apply};
});
