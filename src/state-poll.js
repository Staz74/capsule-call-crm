(function(root){
  "use strict";
  // Share only state version metadata between tabs of the same authenticated account.
  function create() {
    let scope="", channel=null, snapshot=null, at=0, listeners=new Set();
    function close(){
      channel?.close();channel=null;scope="";snapshot=null;at=0;
      for(const wake of listeners)wake(null);
      listeners.clear();
    }
    function valid(rows){
      return Array.isArray(rows)&&rows.length<=2000&&rows.every(row=>row&&typeof row.state_key==="string"&&
        row.state_key.length<=160&&(row.updated_at===null||typeof row.updated_at==="string"&&row.updated_at.length<=64));
    }
    function open(nextScope,onUpdate){
      if(scope===nextScope)return;
      close();scope=nextScope;
      if(typeof BroadcastChannel==="undefined"||!scope)return;
      try {
        channel=new BroadcastChannel("capsule-state-versions-v1:"+scope);
        channel.onmessage=event=>{
          const message=event.data;
          if(message?.scope!==scope||!Number.isFinite(message.at)||message.at>Date.now()+5000||
             Date.now()-message.at>300000||!valid(message.rows))return;
          if(message.at<at)return;
          snapshot=message.rows;at=message.at;
          for(const wake of listeners)wake(snapshot);
          listeners.clear();
          onUpdate?.(snapshot);
        };
      } catch {channel=null;}
    }
    async function read(nextScope,force,fetcher,onUpdate){
      open(nextScope,onUpdate);
      const fresh=()=>snapshot&&Date.now()-at<(force?15000:300000);
      if(fresh())return snapshot;
      const load=async()=>{
        const rows=await fetcher();
        if(scope===nextScope&&valid(rows)){
          snapshot=rows;at=Date.now();
          try{channel?.postMessage({scope,at,rows})}catch{}
        }
        return rows;
      };
      if(!channel||!globalThis.navigator?.locks?.request)return load();
      let result;
      try { result=await navigator.locks.request("capsule-state-versions-v1:"+nextScope,{ifAvailable:true},async lock=>{
        if(!lock)return null;
        return fresh()?snapshot:await load();
      }); } catch { return load(); }
      if(result!==null)return result;
      const shared=await new Promise(resolve=>{
        let timer;
        const wake=rows=>{clearTimeout(timer);listeners.delete(wake);resolve(rows)};
        listeners.add(wake);timer=setTimeout(()=>wake(null),2500);
      });
      return shared||await load();
    }
    return {read,close};
  }
  const api={create};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else root.ccStatePoll=api;
})(globalThis);
