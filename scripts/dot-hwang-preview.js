(() => {
  if (location.hostname !== "127.0.0.1" || location.port !== "8787") return;
  let thread = null, unread = false, failNext = false;
  const copy = value => structuredClone(value);
  window.ccDotDemoTransport = (action, args = {}) => {
    if (action === "demo-alert") {
      thread = { id:"demo-dot-1", title:"Vérifier la présence LPP", summary:"Exemple fictif pour tester le panneau.",
        period_start:"2026-12-01", period_end:"2026-12-07", suggested_action:"Préparer une écoute ciblée.",
        metrics:{current:42,denominator:100,unit:"%"}, status:"open",
        messages:[{sender_kind:"dot",body:"Peux-tu vérifier les écoutes de cette période ?",created_at:new Date().toISOString()}] };
      unread = true; return {};
    }
    if (action === "inbox-list") return {authorized:true,replyEnabled:true,unreadCount:unread?1:0,
      threads:thread && thread.status!=="resolved" ? [{...copy(thread),createdAt:new Date().toISOString(),unread}] : []};
    if (!thread || args.threadId !== thread.id) throw new Error("Fil fictif indisponible.");
    if (action === "inbox-read") { unread=false; return {thread:copy(thread),replyEnabled:true,unreadCount:0}; }
    if (action === "inbox-claim") { thread.status="claimed"; return {claimed:true}; }
    if (action === "inbox-reply") {
      if (failNext) { failNext=false; throw new Error("Envoi fictif refusé. Le brouillon est conservé."); }
      thread.messages.push({sender_kind:"user",body:args.message,created_at:new Date().toISOString()}); return {};
    }
    if (action === "demo-validate") { thread.status="resolved"; return {confirmed:true,thread:copy(thread)}; }
    throw new Error("Action de démonstration inconnue.");
  };
  window.ccDotDemoFailNext = () => { failNext=true; };
  if (new URLSearchParams(location.search).has("hwangDemoSeed")) window.ccDotDemoTransport("demo-alert");
  function ready() {
    if (document.querySelector("#ccHwangDemo") || !window.ccDotHwangPreview) return;
    const api = window.ccDotHwangPreview, box = document.createElement("details");
    box.id="ccHwangDemo";
    box.style.cssText="position:fixed;bottom:12px;left:min(245px,18vw);z-index:1399;max-width:min(650px,75vw);padding:9px 12px;border:1px solid #a54c79;border-radius:13px;background:#291725;color:#fff4fa;box-shadow:0 8px 25px #10091488;font:12px system-ui";
    box.innerHTML='<summary style="cursor:pointer;font-weight:700;color:#ffb5ce">Tester Dot · aperçu local</summary><div class="hwang-controls" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px"></div>';
    const controls=box.querySelector(".hwang-controls");
    const reset=()=>{api.pauseIdle();api.rest();};
    function button(label, fn) {
      const b=document.createElement("button");b.type="button";b.textContent=label;
      b.style.cssText="border:1px solid #a54c79;border-radius:8px;background:#49243d;color:#fff4fa;padding:6px 9px;cursor:pointer;font:inherit";
      b.onclick=fn;controls.append(b);
    }
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    button("Tester alerte → validation", async event => {
      const control = event.currentTarget;
      control.disabled = true;
      try {
        reset(); api.close();
        await api.trigger(); // Fictitious local alert, including the boxing animation.
        await wait(4000);
        api.open();
        await wait(300);
        await api.openThread("demo-dot-1");
        await wait(2000);
        api.close();
        await api.validate("demo-dot-1"); // Confirmed only by the local demo transport.
      } finally { control.disabled = false; }
    });
    for(const [label,kind] of [["Marche","walk"],["Regard","look"],["Assise","sit"]])
      button(label,()=>{reset();api.gesture(kind);});
    for(const [label,kind] of [["Micro","micro"],["Boxe","alert"],["Validation","validation"]])
      button(label,()=>{reset();void api.play(kind);});
    button("Alerte fictive",async()=>{reset();await api.trigger();});
    button("Alerte pendant marche",()=>{reset();api.gesture("walk");setTimeout(()=>void api.trigger(),750);});
    button("Panneau",()=>{reset();api.open();});
    button("Refuser prochain envoi",()=>window.ccDotDemoFailNext());
    const select=document.createElement("select");
    select.style.cssText="background:#321c2d;color:white;padding:5px;border:1px solid #a54c79;border-radius:6px";
    for(const [value,label] of [["walk","Marche"],["look","Regard"],["sit","Assise"]]) select.add(new Option(label,value));
    controls.append(select);
    const frame=document.createElement("input");frame.type="range";frame.min="0";frame.max="7";frame.value="0";frame.setAttribute("aria-label","Image de la pose");
    const number=document.createElement("span");number.textContent="Image 0";
    const scrub=()=>{reset();number.textContent="Image "+frame.value;api.scrub(select.value,Number(frame.value));};
    select.onchange=()=>{frame.max=String({walk:7,look:8,sit:11}[select.value]);frame.value="0";scrub();};
    frame.oninput=scrub;controls.append(frame,number);
    const speed=document.createElement("select");
    speed.style.cssText=select.style.cssText;speed.setAttribute("aria-label","Vitesse des poses");
    for(const n of [".25",".5","1","2"])speed.add(new Option(n+"×",n));
    speed.value="1";speed.onchange=()=>api.speed(Number(speed.value));controls.append(speed);
    button("Rejouer",async()=>{
      reset();
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      for(const [kind,delay] of [["walk",7300],["look",2200],["sit",5500],["micro",1400],["alert",1600],["validation",2600]]){
        api.rest();
        if(["walk","look","sit"].includes(kind))api.gesture(kind);else void api.play(kind);
        await wait(delay);
      }
    });
    document.body.append(box);
    const update=()=>box.hidden=location.hash!=="#synthesis";
    addEventListener("hashchange",update);update();
  }
  addEventListener("cc:dot-preview-ready",ready);
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",ready);else ready();
})();
