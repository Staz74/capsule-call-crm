import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const output = process.env.DOT_PREVIEW_OUTPUT || path.join(os.tmpdir(),'dot-conversation-preview');
await fs.mkdir(output,{recursive:true});
const profile = await fs.mkdtemp(path.join(os.tmpdir(),'dot-chrome-'));
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check',
  '--remote-debugging-port=9229','--user-data-dir='+profile,'about:blank'
],{stdio:'ignore',windowsHide:true});
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
let socket;
try {
  let targets;
  for(let i=0;i<80;i++){try { targets=await (await fetch('http://127.0.0.1:9229/json/list')).json(); break; } catch { await delay(150); }}
  assert.ok(targets?.length,'Chrome unavailable');
  socket=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let id=0; const pending=new Map();
  socket.onmessage=event=>{const m=JSON.parse(event.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});socket.send(JSON.stringify({id:n,method,params}));});
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  const wait=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await delay(100);}throw Error('Timeout: '+expression);};
  const metrics=(width,height,mobile=false)=>send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});
  const shot=async name=>{const r=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(output,name+'.png'),Buffer.from(r.data,'base64'));};
  await send('Page.enable'); await send('Runtime.enable'); await metrics(1366,768);
  await send('Page.navigate',{url:'http://127.0.0.1:8794/#synthesis'});
  try { await wait('!!window.ccDotHwangPreview'); } catch(error) {
    console.error(await evaluate(`({url:location.href, state:document.readyState, title:document.title, preview:window.ccDotConversationPreview, fixture:window.ccDashboardPreviewReadOnly, transport:typeof window.ccDotDemoTransport, installed:window.__ccDotAssistantInstalled, root:!!document.querySelector('#ccDotAssistant'), scripts:[...document.scripts].filter(s=>s.src.includes('dot')).map(s=>s.src)})`));
    throw error;
  }
  await evaluate('void window.ccDotHwangPreview.open()');
  await delay(120); await shot('dot-surprise');
  await wait('document.querySelector("#ccDotPanel").dataset.open === "true"');
  assert.equal(await evaluate('document.querySelector(".cc-dot-character").src.includes("sprites/look/02.webp")'),true);
  assert.equal(await evaluate('document.body.textContent.includes("Voir les alertes de la journée")'),false);
  await evaluate('window.ccDotHwangPreview.close({immediate:true})');
  await evaluate('window.ccDotHwangPreview.trigger()');
  await evaluate('window.ccDotHwangPreview.open()');
  await wait('document.querySelector("#ccDotPanel")?.dataset.open === "true"');
  await wait('!!document.querySelector(".cc-dot-claim")');
  await delay(300); await shot('desktop-alert');
  assert.equal(await evaluate('document.querySelectorAll(".cc-dot-actions button").length'),1);
  assert.equal(await evaluate('document.querySelector(".cc-dot-claim").textContent'),'Je m’en occupe');
  await evaluate('document.querySelector(".cc-dot-claim").click()');
  await wait('document.querySelector(".cc-dot-claimed")?.textContent === "En cours"');
  await evaluate(`(()=>{const t=document.querySelector(".cc-dot-reply-form textarea");t.value="Question sur cette alerte";t.dispatchEvent(new Event("input",{bubbles:true}));t.form.requestSubmit();})()`);
  await wait('document.querySelector(".cc-dot-messages")?.textContent.includes("Question sur cette alerte")');
  await evaluate(`(()=>{window.ccDotDemoFailNext();const t=document.querySelector('.cc-dot-reply-form textarea');t.value='Brouillon à conserver';t.dispatchEvent(new Event('input',{bubbles:true}));t.form.requestSubmit();})()`);
  await wait('!!document.querySelector(".cc-dot-error")');
  assert.equal(await evaluate('document.querySelector(".cc-dot-reply-form textarea").value'),'Brouillon à conserver');
  await evaluate('document.querySelector(".cc-dot-reply-form").requestSubmit()');
  await wait('document.querySelector(".cc-dot-messages")?.textContent.includes("Brouillon à conserver")');
  await shot('desktop-reply');
  const bounds=()=>evaluate(`(()=>{const p=document.querySelector("#ccDotPanel").getBoundingClientRect(),a=document.querySelector(".cc-dot-toggle").getBoundingClientRect();return {p:{l:p.left,r:p.right,t:p.top,b:p.bottom},a:{l:a.left,r:a.right,t:a.top,b:a.bottom},w:innerWidth,h:innerHeight};})()`);
  const check=async()=>{const {p,a,w,h}=await bounds();assert.ok(p.l>=-1&&p.t>=-1&&p.r<=w+1&&p.b<=h+1,JSON.stringify({p,w,h}));assert.ok(p.r<=a.l+1||p.l>=a.r-1||p.b<=a.t+1||p.t>=a.b-1,JSON.stringify({p,a}));};
  await check();
  for(const [w,h,m] of [[1920,1080,false],[390,844,true]]){
    await metrics(w,h,m); await delay(400); await check(); await shot(m?'mobile-alert':'large-desktop-alert');
  }
  await evaluate('window.ccDotHwangPreview.close({immediate:true})');
  await metrics(1366,768); await delay(400);
  const dragTo=async (x,y)=>{
    const a=await evaluate(`(()=>{const r=document.querySelector('.cc-dot-toggle').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`);
    const mouse=(type,x,y,buttons)=>send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons,clickCount:1});
    await mouse('mousePressed',a.x,a.y,1);await mouse('mouseMoved',x+a.w/2,y+a.h/2,1);await mouse('mouseReleased',x+a.w/2,y+a.h/2,0);
    assert.equal(await evaluate('!document.querySelector("#ccDotPanel").hidden'),false,'Drag opened panel');
  };
  for(const [x,y] of [[8,8],[1246,8],[8,638],[1246,638],[620,320]]){
    await dragTo(x,y); await evaluate('void window.ccDotHwangPreview.open()');
    await wait('document.querySelector("#ccDotPanel").dataset.open === "true"');
    await delay(300); await check(); await evaluate('window.ccDotHwangPreview.close({immediate:true})');
  }
  await dragTo(1246,8); await evaluate('void window.ccDotHwangPreview.open()');
  await wait('document.querySelector("#ccDotAssistant").dataset.conversationMotion === "jump"');
  await evaluate('window.ccDotHwangPreview.close({immediate:true})');
  assert.equal(await evaluate('document.querySelector("#ccDotPanel").hidden'),true);
  if (process.env.DOT_PREVIEW_VIDEO === '1') {
    await evaluate('window.ccDotHwangPreview.close({immediate:true})');
    await metrics(1100,760); await delay(400);
    const anchor=await evaluate(`(()=>{const r=document.querySelector('.cc-dot-toggle').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
    const mouse=(type,x,y,buttons)=>send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons,clickCount:1});
    await mouse('mousePressed',anchor.x,anchor.y,1);
    await mouse('mouseMoved',anchor.x,64,1);
    await mouse('mouseReleased',anchor.x,64,0);
    const frames=[], start=Date.now();
    const capture=async ms=>{const end=Date.now()+ms;while(Date.now()<end){const r=await send('Page.captureScreenshot',{format:'jpeg',quality:72});frames.push({at:Date.now()-start,data:r.data});await delay(45);}};
    await capture(450);
    await evaluate('void window.ccDotHwangPreview.open()');
    await capture(1900);
    await evaluate('window.ccDotHwangPreview.close()');
    await capture(650);
    await evaluate('void window.ccDotHwangPreview.open()');
    await capture(1600);
    const video=await evaluate(`(async()=>{
      const frames=${JSON.stringify(frames)}, canvas=document.createElement('canvas');canvas.width=1100;canvas.height=760;
      const ctx=canvas.getContext('2d'), images=await Promise.all(frames.map(f=>new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=reject;im.src='data:image/jpeg;base64,'+f.data;})));
      const stream=canvas.captureStream(24), recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'}), chunks=[];
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
      const done=new Promise(resolve=>recorder.onstop=resolve);ctx.drawImage(images[0],0,0);recorder.start();
      const begin=performance.now();let i=0;await new Promise(resolve=>{function tick(now){const elapsed=now-begin;while(i+1<frames.length&&frames[i+1].at<=elapsed)i++;ctx.drawImage(images[i],0,0);if(i===frames.length-1){setTimeout(resolve,180);return;}requestAnimationFrame(tick);}requestAnimationFrame(tick);});
      recorder.stop();await done;stream.getTracks().forEach(t=>t.stop());
      return await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(new Blob(chunks,{type:'video/webm'}));});
    })()`);
    await fs.writeFile(path.join(output,'transition-dot.webm'),Buffer.from(video,'base64'));
  }
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await evaluate('window.ccDotHwangPreview.close({immediate:true}); window.ccDotHwangPreview.open()');
  await wait('document.querySelector("#ccDotPanel")?.dataset.open === "true"'); await check();
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  await evaluate('window.ccDotHwangPreview.openThread("demo-dot-1")');
  await wait('!!document.querySelector(".cc-dot-actions button")');
  assert.equal(await evaluate('document.querySelector(".cc-dot-actions button").textContent'),'Valider l’alerte');
  await evaluate('document.querySelector(".cc-dot-actions button").click()');
  await wait('document.querySelector("[data-dot-tab=history]").getAttribute("aria-pressed") === "true" && !!document.querySelector(".cc-dot-thread")');
  assert.equal(await evaluate('document.querySelector(".cc-dot-thread small").textContent.startsWith("Traitée")'),true);
  await evaluate('window.ccDotHwangPreview.close()');
  await wait('document.querySelector("#ccDotAssistant").dataset.dotMotion === "validation"');
  console.log('PASS: claim, reply, validation, history, close animation, responsive bounds and reduced motion. Screenshots:',output);
} finally { socket?.close(); chrome.kill(); }
