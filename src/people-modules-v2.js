/* Presentation only. Existing renderers and controls remain the source of truth. */
(() => {
  "use strict";
  const paths = {
    people:'<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    user:'<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    journey:'<path d="M3 8l9-5 9 5-9 5-9-5zM6 10v6c3 4 9 4 12 0v-6M21 8v7"/>',
    chart:'<path d="M3 21h18M6 17v-5M11 17V8M16 17V4M21 17V9"/>',
    headset:'<path d="M3 14v-3a9 9 0 0 1 18 0v3M3 14v3a2 2 0 0 0 2 2h2v-7H5a2 2 0 0 0-2 2zM21 14v3a2 2 0 0 1-2 2h-2v-7h2a2 2 0 0 1 2 2z"/>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18M8 14h3M14 17h3"/>',
    list:'<path d="M9 6h12M9 12h12M9 18h12M3 6h2M3 12h2M3 18h2"/>',
    userPlus:'<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a7 7 0 0 1 14 0v2M19 8v8M15 12h8"/>',
    check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    star:'<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    target:'<circle cx="11" cy="13" r="8"/><circle cx="11" cy="13" r="4"/><path d="m11 13 9-9M16 4h4v4"/>',
    alert:'<path d="M10.3 4.5a2 2 0 0 1 3.4 0l7.5 13a2 2 0 0 1-1.7 3H4.5a2 2 0 0 1-1.7-3zM12 9v4M12 16h.01"/>'
  };
  function icon(name) {
    const span=document.createElement("span");
    span.className="people-icon";
    span.setAttribute("aria-hidden","true");
    span.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+(paths[name]||paths.user)+'</svg>';
    return span;
  }
  function decorate() {
    const heads=[
      ["#screen-employees .employees-hero","people"],
      ["#screen-profile > .head","user"],
      ["#screen-onboarding > .head","journey"],
      ["#screen-performance .head","chart"],
      ["#screen-quality > .head","headset"]
    ];
    heads.forEach(([selector,name])=>document.querySelectorAll(selector).forEach(head=>{
      if(head.classList.contains("people-heading"))return;
      head.classList.add("people-heading");
      head.prepend(icon(name));
      if(selector==="#screen-onboarding > .head") {
        const eyebrow=head.querySelector(".eyebrow");
        if(eyebrow)eyebrow.textContent="INTÉGRATION · SUIVI DES NOUVEAUX COLLABORATEURS";
        const title=head.querySelector("h1");
        if(title)title.textContent="Onboarding";
        if(title&&!head.querySelector(".sub")) {
          const description=document.createElement("div");
          description.className="sub";
          description.textContent="Suivez et accompagnez l’intégration de chaque nouveau collaborateur.";
          title.after(description);
        }
      }
    }));
    document.querySelectorAll("#screen-profile .profile-kpis .card").forEach((card,i)=>{
      if(!card.querySelector(".people-icon"))card.prepend(icon(["calendar","check","headset","clock"][i]));
    });
    document.querySelectorAll("#screen-quality .grid .card").forEach((card,i)=>{
      if(!card.querySelector(".people-icon"))card.prepend(icon(["headset","star","people","alert"][i]));
    });
    // These are existing employee statuses used by the profile and onboarding.
    // Keep the existing status filter usable for both without adding a new filter.
    const statusFilter=document.querySelector("#statusFilter");
    if(statusFilter) ["Débutant","Autonome"].forEach(status=>{
      if(!Array.from(statusFilter.options).some(option=>option.value===status)) {
        statusFilter.add(new Option(status,status));
      }
    });
  }
  function enhanceCandidates() {
    const screen=document.querySelector("#screen-candidates");
    const table=screen?.querySelector("#candidatesTable");
    if(!screen||!table)return;
    const head=screen.querySelector(":scope > .head");
    if(head&&!head.classList.contains("candidate-heading")) {
      head.classList.add("candidate-heading");
      head.prepend(icon("people"));
    }
    screen.querySelectorAll(".metrics .card").forEach((card,i)=>{
      if(!card.querySelector(".people-icon"))card.prepend(icon(["calendar","userPlus","alert"][i]));
    });
    const panelHead=screen.querySelector(":scope > .panel > .panel-head");
    if(panelHead&&!panelHead.querySelector(".people-icon"))panelHead.prepend(icon("list"));
    const mainButton=head?.querySelector('[data-modal="candidate"]');
    const allowed=()=>!!mainButton&&!mainButton.hidden&&!mainButton.disabled&&mainButton.getAttribute("aria-hidden")!=="true"&&getComputedStyle(mainButton).display!=="none"&&getComputedStyle(mainButton).visibility!=="hidden";
    function syncEmptyAction() {
      const add=table.querySelector(".candidate-empty-add");
      if(add)add.hidden=!allowed();
    }
    function decorateRows() {
      table.querySelectorAll("tr").forEach(row=>{
        const status=row.cells[4]?.textContent.trim();
        if(status)row.dataset.candidateState=status;
      });
      const empty=table.querySelector(".empty");
      if(!empty||empty.dataset.candidateEmpty)return;
      empty.dataset.candidateEmpty="true";
      const art=document.createElement("span");
      art.className="candidate-empty-art";
      art.setAttribute("aria-hidden","true");
      art.innerHTML='<svg viewBox="0 0 160 96" fill="none"><g stroke="#ff91c3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><g transform="rotate(-8 79 49)"><rect x="55" y="17" width="49" height="68" rx="7" fill="#582541"/><rect x="67" y="12" width="25" height="10" rx="4" fill="#9f3c6d"/><path d="m63 35 3 3 5-6m6 4h17m-31 13 3 3 5-6m6 4h17m-31 13 3 3 5-6m6 4h17"/></g><g fill="#f477ac" stroke="none"><path d="M124 20c-10-12-15-1-5 5-13-2-13 10 0 8-8 9 2 14 7 3 5 11 15 6 8-3 13 2 13-10 0-8 10-7 4-17-5-5z"/><path d="M32 54c-7-8-11 0-4 4-9-1-9 7 0 6-5 6 2 10 5 2 4 8 11 4 6-2 9 1 9-7 0-6 7-5 3-12-4-4z"/></g><path d="m115 65 5-5m-7 0 7 6M43 30l3-4" stroke="#ffd477"/></g></svg>';
      const filter=screen.querySelector("#candidateStatusFilter")?.value;
      const title=document.createElement("b");
      title.textContent="Aucun candidat dans cette vue";
      const description=document.createElement("p");
      description.textContent=filter?"Aucun candidat ne correspond au statut sélectionné.":"Ajoutez les personnes validées par la RH pour préparer leur arrivée.";
      empty.replaceChildren(art,title,description);
      if(mainButton) {
        const add=document.createElement("button");
        add.type="button";add.className="btn primary candidate-empty-add";
        add.textContent="＋ Ajouter un candidat validé";
        add.hidden=!allowed();
        add.addEventListener("click",()=>{if(allowed())mainButton.click()});
        empty.append(add);
      }
    }
    new MutationObserver(decorateRows).observe(table,{childList:true,subtree:true});
    if(mainButton)new MutationObserver(syncEmptyAction).observe(mainButton,{attributes:true,attributeFilter:["hidden","disabled","style","class","aria-hidden"]});
    new MutationObserver(syncEmptyAction).observe(screen,{attributes:true,attributeFilter:["class"]});
    decorateRows();
  }
  // The existing onboarding renderer supplies all actions, notes and validation.
  // Move its controls into an accordion row and a horizontal step selector.
  function enhanceOnboarding() {
    if(typeof window.renderOnboardingDetail!=="function" || typeof window.renderOnboarding!=="function")return;
    const originalDetail=window.renderOnboardingDetail;
    const originalList=window.renderOnboarding;
    const detail=()=>document.querySelector("#onboardingDetail");
    const table=()=>document.querySelector("#onboardingTable");
    const screen=document.querySelector("#screen-onboarding");
    if(!screen||!detail()||!table())return;
    const parking=document.createElement("div");
    parking.hidden=true;
    screen.append(parking);
    function decorateRows() {
      const employees=window.crmPerformanceContext?.().employees||[];
      table().querySelectorAll("tr[data-onboard-detail]").forEach(row=>{
        const id=row.dataset.onboardDetail,employee=employees.find(e=>String(e.id)===id);
        if(!employee||row.querySelector(".people-step-indicators"))return;
        let saved={};
        try{saved=JSON.parse(localStorage.getItem("cc_onboarding_steps_"+id)||"{}")}catch{}
        const indicators=document.createElement("div");
        indicators.className="people-step-indicators";
        ["Brokerlink","3CX","Formation","Production","Autonomie"].forEach((label,i)=>{
          const done=saved[i]==="completed"||(i===3&&["Débutant","Autonome"].includes(employee.status))||(i===4&&employee.status==="Autonome");
          const step=document.createElement("span");
          step.className=done?"is-done":saved[i]==="blocked"?"is-blocked":"";
          step.textContent=(done?"✓ ":"")+label;
          indicators.append(step);
        });
        row.cells[1]?.append(indicators);
        if(window.crmCanPage?.("profile")===true && row.cells[0]) {
          const profile=document.createElement("button");
          profile.type="button";
          profile.className="onboard-profile-link";
          profile.dataset.profile=id;
          profile.textContent="Voir le profil ↗";
          profile.setAttribute("aria-label","Voir le profil de "+employee.name);
          row.cells[0].append(profile);
        }
        row.tabIndex=0;
        row.querySelectorAll("button[data-onboard-detail]").forEach(button=>{
          button.setAttribute("aria-expanded","false");
          button.setAttribute("aria-controls","people-onboarding-expanded");
        });
      });
    }
    function park() {
      const d=detail();
      if(d)parking.append(d);
      table().querySelectorAll(".onboard-expanded").forEach(row=>row.remove());
    }
    function place(id) {
      const row=Array.from(table().querySelectorAll("tr[data-onboard-detail]")).find(r=>r.dataset.onboardDetail===String(id));
      if(!row)return;
      park();
      table().querySelectorAll(".people-selected").forEach(r=>r.classList.remove("people-selected"));
      row.classList.add("people-selected");
      const expanded=document.createElement("tr"),cell=document.createElement("td");
      expanded.className="onboard-expanded";
      expanded.id="people-onboarding-expanded";
      cell.colSpan=6;
      cell.append(detail());
      expanded.append(cell);
      row.after(expanded);
      row.querySelectorAll("button[data-onboard-detail]").forEach(b=>b.setAttribute("aria-expanded","true"));
    }
    window.renderOnboardingDetail=function(id,step) {
      const focused=document.activeElement;
      const focusKind=focused?.matches("[data-onboard-status]")?"status":focused?.matches("[data-open-onboard-step]")?"step":"";
      if(step===undefined) {
        const employee=(window.crmPerformanceContext?.().employees||[]).find(e=>String(e.id)===String(id));
        let saved={};
        try{saved=JSON.parse(localStorage.getItem("cc_onboarding_steps_"+id)||"{}")}catch{}
        const next=Array.from({length:5},(_,i)=>i).find(i=>!(saved[i]==="completed"||(i===3&&["Débutant","Autonome"].includes(employee?.status))||(i===4&&employee?.status==="Autonome")));
        step=next??4;
      }
      originalDetail.call(this,id,step);
      const d=detail();
      if(!d||d.dataset.currentDetail!==String(id))return;
      const employee=(window.crmPerformanceContext?.().employees||[]).find(e=>String(e.id)===String(id));
      const header=d.querySelector(".panel-head");
      if(header&&employee&&!header.querySelector(".onboard-person-avatar")) {
        const avatar=document.createElement("span");
        avatar.className="onboard-person-avatar";
        avatar.setAttribute("aria-hidden","true");
        avatar.textContent=employee.initials||String(employee.name||"").split(/\s+/).slice(0,2).map(part=>part[0]||"").join("").toUpperCase();
        header.prepend(avatar);
      }
      // The original renderer supplies both the count and the progress width.
      const track=d.querySelector(".detail-track");
      const count=track?.previousElementSibling?.querySelector(".pill");
      if(count&&!count.dataset.withPercent) {
        const percent=track.querySelector("span")?.style.width;
        if(percent) {
          count.append(document.createTextNode(" · "+percent));
          count.dataset.withPercent="true";
        }
      }
      const tiles=Array.from(d.querySelectorAll(".onboard-step-tile"));
      const content=d.querySelector(".onboard-step-content");
      if(tiles.length) {
        const track=document.createElement("div");
        track.className="onboard-steps";
        tiles[0].before(track);
        tiles.forEach(tile=>{
          if(tile.textContent.includes("Terminé"))tile.classList.add("step-complete");
          track.append(tile);
        });
        if(content)track.after(content);
      }
      place(id);
      if(focusKind==="status")d.querySelector("[data-onboard-status]")?.focus();
      if(focusKind==="step")d.querySelector(".onboard-step-tile.selected")?.focus();
    };
    window.renderOnboarding=function(...args) {
      const id=detail()?.dataset.currentDetail;
      const selected=detail()?.querySelector(".onboard-step-tile.selected")?.dataset.openOnboardStep?.split(":")[1] ?? null;
      park();
      const result=originalList.apply(this,args);
      decorateRows();
      if(id && Array.from(table().querySelectorAll("tr[data-onboard-detail]")).some(r=>r.dataset.onboardDetail===id)) {
        window.renderOnboardingDetail(id,selected);
      }
      return result;
    };
    screen.addEventListener("click",event=>{
      const row=event.target.closest("tr[data-onboard-detail]");
      if(!row||!table().contains(row))return;
      const interactive=event.target.closest("button,a,input,select,textarea");
      if(interactive&&!interactive.matches("[data-onboard-detail]"))return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const id=row.dataset.onboardDetail;
      if(row.classList.contains("people-selected")) {
        park();
        row.classList.remove("people-selected");
        row.querySelectorAll("button[data-onboard-detail]").forEach(b=>b.setAttribute("aria-expanded","false"));
        delete detail().dataset.currentDetail;
      } else window.renderOnboardingDetail(id);
    },true);
    screen.addEventListener("keydown",event=>{
      if(event.target.matches("tr[data-onboard-detail]") && ["Enter"," "].includes(event.key)) {
        event.preventDefault();event.target.querySelector("button[data-onboard-detail]")?.click();
      }
    });
    // Place a detail that the original renderer may already have opened.
    const id=detail().dataset.currentDetail;
    decorateRows();
    if(id)window.renderOnboardingDetail(id,0);
  }
  // Show the saved profile first; the original editor remains available unchanged.
  function enhanceProfile() {
    const content=document.querySelector("#profileContent");
    const identity=document.querySelector("#profileIdentity");
    if(!content||!identity)return;
    let editRequested=false;
    function update() {
      const fields=content.querySelector(".profile-fields");
      if(!fields||!content.querySelector("#pfName")) {
        content.classList.remove("people-profile-summary-mode");
        return;
      }
      if(content.querySelector("[data-people-summary]"))return;
      const summary=document.createElement("div");
      summary.className="people-profile-summary";
      summary.dataset.peopleSummary="";
      const labels=[
        ["E-mail","pfEmail"],["Téléphone","pfPhone"],
        ["Rôle","pfRole"],["Responsable","pfManager"],
        ["Statut","pfStatus"],["Date d’arrivée","pfDate"]
      ];
      labels.forEach(([label,id])=>{
        const input=content.querySelector("#"+id);
        if(!input)return;
        const item=document.createElement("div"),caption=document.createElement("small"),value=document.createElement("strong");
        caption.textContent=label;
        value.textContent=input.value||"Non renseigné";
        if(input.type==="date" && input.value) {
          const parts=input.value.split("-");
          if(parts.length===3)value.textContent=parts[2]+"/"+parts[1]+"/"+parts[0];
        }
        item.append(caption,value);summary.append(item);
      });
      fields.before(summary);
      content.classList.toggle("people-profile-summary-mode",!editRequested);
      editRequested=false;
    }
    identity.addEventListener("click",event=>{
      const button=event.target.closest('[data-profile-tab="info"]');
      if(!button)return;
      editRequested=true;
      if(content.querySelector("#pfName")) {
        event.preventDefault();event.stopImmediatePropagation();
        content.classList.remove("people-profile-summary-mode");
        editRequested=false;
        content.querySelector("#pfName")?.focus();
      }
    },true);
    new MutationObserver(update).observe(content,{childList:true});
    update();
  }
  function init(){decorate();enhanceCandidates();enhanceOnboarding();enhanceProfile()}
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});
  else init();
})();
