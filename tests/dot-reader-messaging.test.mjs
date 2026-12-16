import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

test("Dot reader replies to the exact human message before acknowledging", async () => {
  const nodes = new Map();
  class Element {
    constructor(tag="div") { this.tag=tag; this.children=[]; this.handlers={}; this.dataset={}; this.value=""; }
    addEventListener(name,fn) { this.handlers[name]=fn; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children=items; }
    remove() {}
    reset() {}
    querySelector() { return new Element("button"); }
  }
  const document = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id,new Element()); return nodes.get(id); },
    createElement(tag) { return new Element(tag); }
  };
  const calls=[];
  const fetch=async (_url,opts) => {
    const body=JSON.parse(opts.body); calls.push(body);
    const data=body.action==="dot-inbox" ? {messages:[{message_id:"msg-123",thread_id:"thread-123",topic:"statistics",title:"Test",author:"Wael",body:"Question"}]} :
      body.action==="dot-recipients" ? {recipients:[]} : body.action==="metrics-lpp" ? {presenceLpp:{}} : {};
    return {ok:true,json:async()=>data};
  };
  const session=JSON.stringify({access_token:"fixture",refresh_token:"fixture",expires_at:Math.floor(Date.now()/1000)+3600});
  const context={window:{CRM_SUPABASE_CONFIG:{url:"https://example.supabase.co",publishableKey:"sb_publishable_fixture"}},
    document,localStorage:{getItem:()=>session,setItem(){},removeItem(){}},fetch,crypto,Intl,Date,console};
  vm.runInNewContext(await readFile(new URL("../src/dot-reader.js",import.meta.url),"utf8"),context);
  const button=document.getElementById("pendingButton");
  await button.handlers.click({currentTarget:button});
  const card=document.getElementById("pendingMessages").children[0];
  const reply=card.children.find(x=>x.tag==="textarea"); reply.value="Réponse de test";
  const send=card.children.find(x=>x.tag==="button"); send.onclick();
  for (let i=0;i<5;i++) await new Promise(resolve=>setImmediate(resolve));
  const replyCall=calls.find(x=>x.action==="dot-reply");
  assert.equal(replyCall.inReplyTo,"msg-123");
  assert.equal(replyCall.threadId,"thread-123");
  assert.equal(replyCall.idempotencyKey,"dot-reply:msg-123");
  assert.ok(calls.findIndex(x=>x.action==="dot-ack")>calls.findIndex(x=>x.action==="dot-reply"));
  assert.equal(card.children.filter(x=>x.tag==="button").length,1);
});
