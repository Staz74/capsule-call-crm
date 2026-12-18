import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
const source=await readFile(new URL("../src/state-poll.js",import.meta.url),"utf8");
test("tabs share version metadata only within the same account",async()=>{
  const channels=new Set(),locks=new Set();
  class Channel {
    constructor(name){this.name=name;channels.add(this)}
    postMessage(data){for(const other of channels)if(other!==this&&other.name===this.name)queueMicrotask(()=>other.onmessage?.({data}))}
    close(){channels.delete(this)}
  }
  const navigator={locks:{async request(name,options,fn){
    if(locks.has(name))return fn(null);
    locks.add(name);try{return await fn({name})}finally{locks.delete(name)}
  }}};
  const context=vm.createContext({BroadcastChannel:Channel,navigator,Date,setTimeout,clearTimeout});
  vm.runInContext(source,context);
  const a=context.ccStatePoll.create(),b=context.ccStatePoll.create(),c=context.ccStatePoll.create();
  let calls=0;
  const fetch=async()=>{calls++;await new Promise(r=>setTimeout(r,20));return [{state_key:"employees",updated_at:"2026-12-18"}]};
  const [one,two]=await Promise.all([a.read("user-a|admin",false,fetch),b.read("user-a|admin",false,fetch)]);
  assert.equal(calls,1);assert.equal(one[0].state_key,two[0].state_key);
  await c.read("user-b|rh",false,fetch);assert.equal(calls,2);
  a.close();b.close();c.close();
});
test("unavailable browser locks fall back to a normal request",async()=>{
  class Channel {close(){} postMessage(){}}
  const context=vm.createContext({BroadcastChannel:Channel,navigator:{locks:{request:async()=>{throw Error("unavailable")}}},Date,setTimeout,clearTimeout});
  vm.runInContext(source,context);
  const poll=context.ccStatePoll.create();
  let count=0;await poll.read("account",false,async()=>{count++;return []});
  assert.equal(count,1);poll.close();
});
