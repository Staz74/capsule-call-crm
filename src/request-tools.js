(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.CrmRequestTools=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  function singleFlight(){
    const pending=new Map();
    return function(key,work){
      if(pending.has(key))return pending.get(key);
      const promise=Promise.resolve().then(work).finally(()=>{if(pending.get(key)===promise)pending.delete(key)});
      pending.set(key,promise);return promise;
    };
  }
  function isTransient(error){
    const status=Number(error?.status||error?.context?.status);
    return [408,429,500,502,503,504].includes(status)||(!status&&/fetch|network|timeout|temporar|failed to load/i.test(String(error?.message||"")));
  }
  async function retryRead(work,{sleep=ms=>new Promise(r=>setTimeout(r,ms)),random=Math.random}={}){
    for(let attempt=0;;attempt++){
      try{return await work()}
      catch(error){
        if(attempt>=2||!isTransient(error))throw error;
        const retryAfter=Number(error?.retryAfterSeconds);
        if(Number.isFinite(retryAfter)&&retryAfter>10)throw error;
        const base=Number(error?.status)===429?2000:600;
        await sleep(Math.max(Number.isFinite(retryAfter)?retryAfter*1000:0,base*2**attempt+Math.floor(random()*250)));
      }
    }
  }
  return {singleFlight,isTransient,retryRead};
});
