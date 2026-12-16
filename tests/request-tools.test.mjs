import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const {singleFlight,isTransient,retryRead}=createRequire(import.meta.url)("../src/request-tools.js");
test("concurrent work for the same identity is shared and released",async()=>{
  const run=singleFlight();let calls=0,release;
  const work=()=>{calls++;return new Promise(r=>{release=r})};
  const a=run("user",work),b=run("user",work);
  assert.equal(a,b);await Promise.resolve();assert.equal(calls,1);release(42);
  assert.equal(await a,42);assert.equal(await run("user",()=>43),43);
});
test("failed work is released",async()=>{
  const run=singleFlight();await assert.rejects(run("a",()=>{throw Error("failure")}));
  assert.equal(await run("a",()=>1),1);
});
test("read retries temporary errors with bounded backoff",async()=>{
  const delays=[];let calls=0;
  const result=await retryRead(()=>{if(++calls<3)throw Object.assign(Error("busy"),{status:429});return 7},{sleep:async ms=>delays.push(ms),random:()=>0});
  assert.equal(result,7);assert.deepEqual(delays,[2000,4000]);
});
test("authorization failures and long retry-after are not retried",async()=>{
  assert.equal(isTransient({status:403,message:"network"}),false);
  let calls=0;await assert.rejects(retryRead(()=>{calls++;throw Object.assign(Error("forbidden"),{status:403})},{sleep:async()=>{throw Error("unexpected delay")}}));
  assert.equal(calls,1);
  await assert.rejects(retryRead(()=>{throw Object.assign(Error("busy"),{status:429,retryAfterSeconds:60})},{sleep:async()=>{throw Error("unexpected delay")}}),/busy/);
});
