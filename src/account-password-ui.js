(function(root){
  "use strict";
  const eye='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
  function styles(){
    if(document.getElementById("ccPasswordStyle"))return;
    const style=document.createElement("style");style.id="ccPasswordStyle";
    style.textContent=`
      .cc-password-field{display:flex;align-items:center;gap:6px;min-width:0}
      .cc-password-field input{flex:1;min-width:0}
      .cc-password-eye{display:grid;place-items:center;width:38px;height:38px;flex:none;border:1px solid var(--cc-field-border,#755168);border-radius:9px;background:#352331;color:#ffb5ce;cursor:pointer}
      .cc-password-eye svg{width:19px;height:19px}
      .cc-password-eye[aria-pressed="true"]{color:#ffd477}
      .cc-password-dialog{width:min(440px,calc(100vw - 32px));border:1px solid #ae6287;border-radius:16px;background:#281c29;color:#fff5f8;padding:22px;box-shadow:0 16px 60px #0008}
      .cc-password-dialog [hidden]{display:none!important}
      .cc-password-dialog::backdrop{background:#120c15a8}
      .cc-password-dialog h2{margin:0 0 8px;font-size:20px}
      .cc-password-dialog p{color:#d2bdcc;line-height:1.5;font-size:13px}
      .cc-password-dialog label{display:block;margin:14px 0 6px;font-size:13px}
      .cc-password-dialog input{background:#352331;color:#fff5f8;border:1px solid #755168;border-radius:9px;padding:10px}
      .cc-password-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:16px}
      .cc-password-status{min-height:1.5em;color:#ffb5ce!important}
    `;document.head.appendChild(style);
  }
  function decorate(input, generate){
    if(!input||input.closest(".cc-password-field"))return;
    styles();
    const wrapper=document.createElement("span");wrapper.className="cc-password-field";
    input.before(wrapper);wrapper.appendChild(input);
    const button=document.createElement("button");button.type="button";button.className="cc-password-eye";button.innerHTML=eye;
    button.setAttribute("aria-label","Afficher le mot de passe");button.setAttribute("aria-pressed","false");button.title="Afficher ou masquer";
    button.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();const show=input.type==="password";input.type=show?"text":"password";button.setAttribute("aria-pressed",String(show));button.setAttribute("aria-label",show?"Masquer le mot de passe":"Afficher le mot de passe")});
    wrapper.appendChild(button);
    if(generate){
      const make=document.createElement("button");make.type="button";make.className="btn";make.textContent="Générer";
      make.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();input.value=generate();input.type="password";button.setAttribute("aria-pressed","false");button.setAttribute("aria-label","Afficher le mot de passe");input.dispatchEvent(new Event("input",{bubbles:true}))});
      wrapper.appendChild(make);
    }
  }
  function open({username="",password="",generate,save,title="Mot de passe"}){
    styles();
    const dialog=document.createElement("dialog");dialog.className="cc-password-dialog";
    dialog.innerHTML='<h2></h2><p class="cc-password-account"></p><label>Nouveau mot de passe</label><input type="password" minlength="8" maxlength="72" autocomplete="new-password" aria-label="Nouveau mot de passe"><p class="cc-password-status" role="status"></p><div class="cc-password-actions"><button type="button" class="btn" data-generate>Générer</button><button type="button" class="btn" data-copy hidden>Copier</button><button type="button" class="btn" data-close>Fermer</button><button type="button" class="btn primary" data-save>Enregistrer</button></div>';
    const input=dialog.querySelector("input"),status=dialog.querySelector("[role=status]"),saveButton=dialog.querySelector("[data-save]"),copy=dialog.querySelector("[data-copy]"),gen=dialog.querySelector("[data-generate]");
    dialog.querySelector("h2").textContent=title;
    dialog.querySelector(".cc-password-account").textContent=username?"Compte @"+username:"";
    input.value=password||generate?.()||"";decorate(input);
    let busy=false;
    const complete=()=>{input.readOnly=true;saveButton.hidden=true;gen.hidden=true;copy.hidden=false;status.textContent="Mot de passe enregistré. Copie-le maintenant si nécessaire."};
    if(!save){complete();status.textContent="Mot de passe créé. Copie-le maintenant si nécessaire."}
    gen.hidden=!generate||!save;
    gen.addEventListener("click",()=>{input.value=generate();input.type="password";const eyeButton=input.parentElement.querySelector("button");eyeButton.setAttribute("aria-pressed","false");eyeButton.setAttribute("aria-label","Afficher le mot de passe")});
    dialog.querySelector("[data-close]").addEventListener("click",()=>{if(!busy)dialog.close()});
    dialog.addEventListener("cancel",event=>{if(busy)event.preventDefault()});
    dialog.addEventListener("close",()=>{input.value="";dialog.remove()},{once:true});
    copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText((username?"Identifiant : @"+username+"\n":"")+"Mot de passe : "+input.value);status.textContent="Copié dans le presse-papiers."}catch{status.textContent="Copie indisponible. Affiche le mot de passe pour le sélectionner."}});
    saveButton.addEventListener("click",async()=>{
      if(busy)return;
      if(input.value.length<8||input.value.length>72){status.textContent="Utilise de 8 à 72 caractères.";return}
      busy=true;saveButton.disabled=true;status.textContent="Enregistrement…";
      try{await save(input.value);complete()}catch(error){status.textContent=error.message||"Enregistrement impossible."}
      finally{busy=false;saveButton.disabled=false}
    });
    document.body.appendChild(dialog);dialog.showModal();
  }
  root.CrmPasswordUI={decorate,open};
})(window);
