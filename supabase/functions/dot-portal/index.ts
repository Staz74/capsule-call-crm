import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const projectUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const publishableKeys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
const publishableKey = publishableKeys.default || Object.values(publishableKeys).find((value) => typeof value === "string");
if (!projectUrl || typeof publishableKey !== "string" || !publishableKey.startsWith("sb_publishable_")) {
  throw new Error("Dot reader portal requires the project's publishable API key.");
}

const origin = new URL(projectUrl).origin;
const portalUrl = projectUrl + "/functions/v1/dot-portal";
const apiUrl = projectUrl + "/functions/v1/dot-api";
const cookieName = "cc_dot_reader";
const cookiePath = "/functions/v1/dot-portal";
const cookieLifetime = 7 * 24 * 60 * 60;

type Session = { access_token: string; refresh_token: string; expires_at: number };

function json(data: unknown, status = 200, extraHeaders?: HeadersInit) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store, max-age=0");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(data), { status, headers });
}
function error(code: string, status: number, extraHeaders?: HeadersInit) {
  return json({ error: code }, status, extraHeaders);
}
function pageNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes));
}
function routePath(request: Request) {
  const match = new URL(request.url).pathname.match(/\/dot-portal(?:\/(.*))?$/);
  return match?.[1] ? "/" + match[1].replace(/\/+$/, "") : match ? "/" : null;
}
function sameOrigin(request: Request) {
  return request.headers.get("origin") === origin &&
    (!request.headers.get("sec-fetch-site") || request.headers.get("sec-fetch-site") === "same-origin");
}
function encodeSession(session: Session) {
  return btoa(JSON.stringify(session));
}
function cookieHeader(session: Session) {
  return `${cookieName}=${encodeSession(session)}; HttpOnly; Secure; SameSite=Strict; Path=${cookiePath}; Max-Age=${cookieLifetime}`;
}
function clearCookie() {
  return `${cookieName}=; HttpOnly; Secure; SameSite=Strict; Path=${cookiePath}; Max-Age=0`;
}
function readCookie(request: Request): Session | null {
  const cookies = request.headers.get("cookie") || "";
  const prefix = cookieName + "=";
  const item = cookies.split(/;\s*/).find((part) => part.startsWith(prefix));
  if (!item) return null;
  try {
    const raw = atob(item.slice(prefix.length));
    const session = JSON.parse(raw);
    if (typeof session.access_token !== "string" || session.access_token.length > 5000 ||
        typeof session.refresh_token !== "string" || session.refresh_token.length > 1000 ||
        !Number.isFinite(session.expires_at)) return null;
    return session as Session;
  } catch {
    return null;
  }
}
function defaultPeriod() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return { from: `${parts.year}-${parts.month}-01`, to: `${parts.year}-${parts.month}-${parts.day}` };
}
function validPeriod(from: unknown, to: unknown) {
  if (typeof from !== "string" || typeof to !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return false;
  const start = Date.parse(from + "T00:00:00Z"), end = Date.parse(to + "T00:00:00Z");
  return Number.isFinite(start) && Number.isFinite(end) && (end - start) / 86400000 <= 31;
}
async function readBody(request: Request) {
  const length = Number(request.headers.get("content-length") || "0");
  if (length > 10000) return null;
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
function sessionFromAuth(data: Record<string, unknown>): Session | null {
  if (typeof data.access_token !== "string" || data.access_token.length > 5000 ||
      typeof data.refresh_token !== "string" || data.refresh_token.length > 1000) return null;
  const expiresAt = Number(data.expires_at) || Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600);
  return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: expiresAt };
}
async function refreshSession(session: Session): Promise<Session | null> {
  if (session.expires_at > Math.floor(Date.now() / 1000) + 120) return session;
  try {
    const response = await fetch(projectUrl + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      headers: { "apikey": publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!response.ok) return null;
    return sessionFromAuth(await response.json());
  } catch {
    return null;
  }
}
async function fetchMetric(session: Session, from: string, to: string) {
  const response = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "apikey": publishableKey,
      "Authorization": "Bearer " + session.access_token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "metrics-lpp", from, to }),
  });
  let body: Record<string, unknown> = {};
  try {
    body = await response.json();
  } catch {}
  return { response, body };
}
function statusForApi(status: number) {
  if (status === 401) return error("session_expired", 401, { "Set-Cookie": clearCookie() });
  if (status === 403) return error("dot_read_not_authorized", 403);
  if (status === 422) return error("invalid_period", 422);
  if (status === 503) return error("lpp_source_unavailable", 503);
  return error("lpp_read_failed", 502);
}
async function establishSession(request: Request) {
  if (!sameOrigin(request)) return error("same_origin_required", 403);
  const body = await readBody(request);
  const session = body ? sessionFromAuth(body) : null;
  const period = body ? { from: body.from, to: body.to } : null;
  if (!session || !period || !validPeriod(period.from, period.to)) return error("invalid_session_request", 400);
  const result = await fetchMetric(session, period.from as string, period.to as string);
  if (!result.response.ok) return statusForApi(result.response.status);
  return json(result.body, 200, { "Set-Cookie": cookieHeader(session) });
}
async function readMetrics(request: Request) {
  if (!sameOrigin(request)) return error("same_origin_required", 403);
  const body = await readBody(request);
  const period = body ? { from: body.from, to: body.to } : defaultPeriod();
  if (!validPeriod(period.from, period.to)) return error("invalid_period", 422);
  const existing = readCookie(request);
  if (!existing) return error("login_required", 401);
  const session = await refreshSession(existing);
  if (!session) return error("session_expired", 401, { "Set-Cookie": clearCookie() });
  const result = await fetchMetric(session, period.from as string, period.to as string);
  if (!result.response.ok) return statusForApi(result.response.status);
  const headers: HeadersInit = session.access_token !== existing.access_token ||
      session.refresh_token !== existing.refresh_token
    ? { "Set-Cookie": cookieHeader(session) }
    : {};
  return json(result.body, 200, headers);
}
async function logOut(request: Request) {
  if (!sameOrigin(request)) return error("same_origin_required", 403);
  const existing = readCookie(request);
  if (existing) {
    const session = await refreshSession(existing);
    if (session) {
      try {
        await fetch(projectUrl + "/auth/v1/logout", {
          method: "POST",
          headers: {
            "apikey": publishableKey,
            "Authorization": "Bearer " + session.access_token,
          },
        });
      } catch {}
    }
  }
  return json({ ok: true }, 200, { "Set-Cookie": clearCookie() });
}

function pageHtml(nonce: string) {
  const urlLiteral = JSON.stringify(projectUrl).replaceAll("<", "\\u003c");
  const keyLiteral = JSON.stringify(publishableKey).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="fr"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>Dot · Lecture LPP</title>
<style>
:root{color-scheme:dark;--bg:#170f1c;--card:#321c2d;--surface:#49243d;--pink:#ff80ac;--gold:#ffd477;--green:#83e58c;--muted:#c9b7c5;--line:#a54c79}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(ellipse at 82% 0%,#512041 0,transparent 42%),var(--bg);color:#fff5f8;font:15px/1.5 Inter,Manrope,system-ui,sans-serif;display:grid;place-items:center;padding:24px}
main{width:min(100%,680px)}header{display:flex;align-items:center;gap:14px;margin-bottom:20px}.cat{width:52px;height:52px;border-radius:50%;background:linear-gradient(145deg,#241322,#49243d);border:1px solid var(--line);display:grid;place-items:center;font-size:29px;box-shadow:0 0 24px #ff80ac33}.eyebrow{color:#ffb5ce;font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase}h1{font-size:28px;line-height:1.15;margin:3px 0 0}
.card{background:linear-gradient(145deg,#321c2df2,#241322f5);border:1px solid #a54c79aa;border-radius:20px;padding:24px;box-shadow:0 18px 60px #0005,0 0 28px #e94c8b12}h2{font-size:20px;margin:0 0 5px}.muted{color:var(--muted);margin:0 0 18px}.notice{border:1px solid #a54c7966;background:#49243d66;border-radius:12px;padding:12px 14px;color:#f9dce9;font-size:13px;margin:16px 0 20px}
label{display:block;font-size:13px;font-weight:700;margin:12px 0 6px}input{width:100%;border-radius:10px;border:1px solid #a54c79;background:#211521;color:#fff5f8;padding:12px 13px;font:inherit;outline:none}input:focus{border-color:var(--pink);box-shadow:0 0 0 3px #ff80ac2a}input::placeholder{color:#bfaaba}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}.actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:18px}button{border:1px solid var(--line);border-radius:11px;padding:11px 16px;color:#fff5f8;background:#49243d;cursor:pointer;font:700 14px Inter,Manrope,system-ui,sans-serif}button.primary{background:linear-gradient(110deg,#f477ac,#ff9acb);color:#261323;border-color:#ffb5ce}button:disabled{opacity:.6;cursor:wait}.status{min-height:24px;margin:12px 0 0;color:var(--gold);font-size:13px}.status[data-kind=error]{color:#ff8297}.status[data-kind=success]{color:var(--green)}
[hidden]{display:none!important}.metric{display:flex;align-items:center;justify-content:space-between;gap:14px;background:#241322;border:1px solid #a54c79;border-radius:15px;padding:18px;margin-top:18px}.metric strong{font-size:36px;line-height:1.1;color:var(--green)}.metric small{display:block;color:var(--muted);margin-top:5px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}.meta div{background:#241322;border:1px solid #a54c794d;border-radius:12px;padding:11px}.meta b{display:block;font-size:12px;color:var(--muted);margin-bottom:3px}.meta span{font-variant-numeric:tabular-nums}
footer{font-size:12px;color:var(--muted);text-align:center;margin:15px 4px 0}@media(max-width:520px){body{padding:14px}.card{padding:18px}h1{font-size:24px}.row,.meta{grid-template-columns:1fr}.metric{align-items:flex-start;flex-direction:column}.metric strong{font-size:32px}}
</style></head>
<body><main>
<header><div class="cat" aria-hidden="true">🐈‍⬛</div><div><div class="eyebrow">Capsule Call · Accès Dot</div><h1>Lecture des indicateurs LPP</h1></div></header>
<section class="card" aria-labelledby="title">
<div id="loginView"><h2 id="title">Connexion sécurisée</h2>
<p class="muted">Connectez l’identité Dot dédiée pour consulter les agrégats autorisés.</p>
<div class="notice">Cette page ne donne accès qu’à la présence LPP agrégée. La session est conservée dans un cookie sécurisé, illisible par le JavaScript de la page, sur ce profil de navigateur pendant 7 jours maximum. La tâche planifiée ne pourra la réutiliser que si elle retrouve ce même profil. N’utilisez pas un profil partagé. Aucun salaire, nom, dossier individuel ou détail client n’est affiché.</div>
<form id="loginForm" autocomplete="on">
<label for="email">Adresse de l’identité Dot</label><input id="email" name="username" type="email" autocomplete="username" required>
<label for="password">Mot de passe</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<div class="actions"><button class="primary" id="loginButton" type="submit">Se connecter</button></div>
</form></div>
<div id="readView" hidden>
<div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap"><div><h2>Présence aux rendez-vous LPP</h2><p class="muted" style="margin:4px 0 0">Rendez-vous honorés ÷ (honorés + lapins), sur la période choisie.</p></div><button id="logoutButton" type="button">Déconnexion</button></div>
<form id="periodForm"><div class="row"><div><label for="from">Du</label><input id="from" type="date" required></div><div><label for="to">Au</label><input id="to" type="date" required></div></div>
<div class="actions"><button class="primary" id="readButton" type="submit">Lire les données</button><span class="muted" style="margin:0;font-size:12px">Lecture agrégée, accès révocable</span></div></form>
<div id="metricResult" hidden aria-live="polite">
<div class="metric"><div><b>Résultat sur la période</b><small id="availability"></small></div><strong id="presenceValue">—</strong></div>
<div class="meta"><div><b>RDV honorés / dénominateur</b><span id="volume">—</span></div><div><b>Total de lignes LPP</b><span id="records">—</span></div><div><b>Données actualisées</b><span id="freshness">—</span></div><div><b>Lecture exécutée</b><span id="generated">—</span></div></div>
</div></div>
<p id="status" class="status" role="status" aria-live="polite"></p></section>
<footer>Accès en lecture seule · Authentification Supabase · Révocable par l’administrateur</footer>
</main>
<script nonce="${nonce}">
"use strict";
const SUPABASE_URL=${urlLiteral};
const PUBLISHABLE_KEY=${keyLiteral};
const PORTAL_URL=SUPABASE_URL+"/functions/v1/dot-portal";
const loginView=document.getElementById("loginView"),readView=document.getElementById("readView");
const statusEl=document.getElementById("status");
let currentPeriod=null;
function setStatus(text,kind=""){statusEl.textContent=text;statusEl.dataset.kind=kind}
function setView(connected){loginView.hidden=connected;readView.hidden=!connected}
function tokyoDate(){
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(p=>[p.type,p.value]));
 return {from:parts.year+"-"+parts.month+"-01",to:parts.year+"-"+parts.month+"-"+parts.day};
}
function time(value){if(!value)return "Indisponible";const d=new Date(value);return Number.isNaN(d.getTime())?"Indisponible":new Intl.DateTimeFormat("fr-FR",{timeZone:"Asia/Tokyo",dateStyle:"medium",timeStyle:"short"}).format(d)}
function setPeriod(period){document.getElementById("from").value=period.from;document.getElementById("to").value=period.to;currentPeriod=period}
function showMetric(data){
 const m=data?.presenceLpp;document.getElementById("metricResult").hidden=false;
 const value=document.getElementById("presenceValue"),availability=document.getElementById("availability");
 if(!m||m.available!==true||typeof m.value!=="number"||!Number.isFinite(m.value)){
  value.textContent="Indisponible";availability.textContent=m?.reason||"Mesure indisponible pour cette période.";
  document.getElementById("volume").textContent="Indisponible";document.getElementById("records").textContent="Indisponible";
 }else{
  value.textContent=m.value.toFixed(1)+" %";availability.textContent="Aucune donnée individuelle n’est affichée.";
  document.getElementById("volume").textContent=Number.isFinite(m.numerator)&&Number.isFinite(m.denominator)?m.numerator+" / "+m.denominator:"Indisponible";
  document.getElementById("records").textContent=Number.isFinite(m.totalRecords)?String(m.totalRecords):"Indisponible";
 }
 document.getElementById("freshness").textContent=time(m?.freshAt);document.getElementById("generated").textContent=time(data?.generatedAt);
}
function errorText(code,status){
 if(status===401)return "Connexion requise ou expirée. Connectez l’identité Dot.";
 if(status===403)return "L’identité Dot n’est pas encore autorisée pour cette lecture.";
 if(status===422)return "La période demandée est invalide (31 jours maximum).";
 if(status===503)return "La source LPP est temporairement indisponible.";
 return "Lecture impossible ("+status+"). Réessayez plus tard.";
}
async function post(path,body){
 return fetch(PORTAL_URL+path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
}
async function read(period){
 const response=await post("/read",period);
 if(!response.ok)throw new Error(errorText((await response.json().catch(()=>({}))).error,response.status));
 return response.json();
}
async function login(email,password,period){
 const response=await fetch(SUPABASE_URL+"/auth/v1/token?grant_type=password",{method:"POST",credentials:"omit",headers:{"apikey":PUBLISHABLE_KEY,"Content-Type":"application/json"},body:JSON.stringify({email,password})});
 if(!response.ok)throw new Error("Connexion refusée. Vérifiez l’adresse et le mot de passe de l’identité Dot.");
 const auth=await response.json();
 if(!auth.access_token||!auth.refresh_token)throw new Error("Supabase n’a pas établi de session.");
 try{
  const established=await post("/session",{access_token:auth.access_token,refresh_token:auth.refresh_token,expires_in:auth.expires_in,expires_at:auth.expires_at,from:period.from,to:period.to});
  if(!established.ok)throw new Error(errorText((await established.json().catch(()=>({}))).error,established.status));
  return await established.json();
 }finally{
  auth.access_token="";auth.refresh_token="";
 }
}
document.getElementById("loginForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=document.getElementById("loginButton"),period=tokyoDate();setPeriod(period);button.disabled=true;setStatus("Connexion et vérification de l’accès…");
 try{
  const data=await login(document.getElementById("email").value.trim(),document.getElementById("password").value,period);
  document.getElementById("password").value="";setView(true);showMetric(data);setStatus("Première lecture terminée. La session est conservée dans le cookie sécurisé du navigateur.","success");
 }catch(error){setStatus(error instanceof Error?error.message:"Connexion impossible.","error");}
 finally{button.disabled=false;}
});
document.getElementById("periodForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=document.getElementById("readButton"),period={from:document.getElementById("from").value,to:document.getElementById("to").value};button.disabled=true;setStatus("Lecture LPP…");
 try{const data=await read(period);currentPeriod=period;showMetric(data);setStatus("Lecture terminée.","success");}
 catch(error){if((error instanceof Error)&&error.message.startsWith("Connexion requise"))setView(false);setStatus(error instanceof Error?error.message:"Lecture impossible.","error");}
 finally{button.disabled=false;}
});
document.getElementById("logoutButton").addEventListener("click",async()=>{
 try{await post("/logout",{});}catch{}
 document.getElementById("metricResult").hidden=true;document.getElementById("loginForm").reset();setView(false);setStatus("Session révoquée et cookie supprimé de ce navigateur.","success");
});
const initial=tokyoDate();setPeriod(initial);
read(initial).then(data=>{setView(true);showMetric(data);setStatus("Session navigateur réutilisée.","success");}).catch(error=>{
 setView(false);
 const message=error instanceof Error?error.message:"Connexion requise.";
 if(message.startsWith("L’identité Dot"))setStatus(message,"error");else setStatus("Aucune session Dot réutilisable dans ce navigateur. Connectez-vous ci-dessous.");
});
</script>
</body></html>`;
}

Deno.serve(async (request: Request) => {
  const route = routePath(request);
  if (!route) return error("not_found", 404);
  if (route === "/" && (request.method === "GET" || request.method === "HEAD")) {
    const nonce = pageNonce();
    const headers = new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src ${origin}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    });
    return new Response(request.method === "HEAD" ? null : pageHtml(nonce), { headers });
  }
  if (request.method !== "POST") return error("method_not_allowed", 405, { "Allow": "POST" });
  if (route === "/session") return await establishSession(request);
  if (route === "/read") return await readMetrics(request);
  if (route === "/logout") return await logOut(request);
  return error("not_found", 404);
});
