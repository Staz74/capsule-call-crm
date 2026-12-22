// Adaptateur de recette exclusivement local.
const api={
  load:async()=>await (await fetch("/state")).json(),
  saveChannel:async(id,data)=>write({op:"channel",id,data}),
  record:async(id,data,request)=>write({op:"record",id,data,request}),
  link:async(id,job)=>write({op:"link",id,job}),
  comments:async(id,total)=>write({op:"comments",id,total}),
  newCampaign:(job)=>controller.handleClick && write({op:"record",id:job.id,data:{type:"new",date:ccRecruitmentPublications.day()},request:crypto.randomUUID()}).then(()=>controller.refresh())
};
async function write(data){
  const r=await fetch("/state",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  if(!r.ok)throw Error("Échec de la recette");
}
const controller=ccRecruitmentPublications.create({api,campaignDetail:a=>"<p>"+a.title+"</p>"});
const root=document.querySelector("#root");
root.addEventListener("click",e=>controller.handleClick(e));
root.addEventListener("change",e=>controller.handleChange(e));
root.addEventListener("toggle",e=>controller.handleToggle(e),true);
controller.mount(root);void controller.refresh();
