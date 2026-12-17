// GitHub receives only a neutral bell and a random delivery nonce, never CRM data.
const repo = "Staz74/capsule-call-agent-coordination";
const api = "https://api.github.com";
const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const json64 = value => encode(new TextEncoder().encode(JSON.stringify(value)));
export const wakeBody = nonce => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nonce)) throw Error("invalid_nonce");
  return "Nouveau message disponible dans le CRM.\n\n<!-- delivery:" + nonce + " -->";
};
export function wakeConfig(env) {
  // Public identifiers for the single approved installation. Provisioning the
  // matching private key enables this channel; either flag can suspend it.
  const pr = 3, app = "6247412", installation = "193609740";
  const key = env("DOT_WAKE_APP_PKCS8");
  if (env("DOT_WAKE_APPROVED") === "false" || !key) return null;
  return { pr, app, installation, key };
}
// GitHub downloads RSA PKCS#1 keys; Web Crypto imports PKCS#8.
export function privateKeyDer(value) {
  const normalized = value.replace(/\\n/g,"\n");
  const pkcs1 = normalized.includes("-----BEGIN RSA PRIVATE KEY-----");
  const b64 = normalized.replace(/-----[^-]+-----|\s/g,"");
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  if (!pkcs1) return bytes;
  const join = (...parts) => {
    const result = new Uint8Array(parts.reduce((n,p) => n+p.length,0));
    let offset=0; for (const part of parts) { result.set(part,offset); offset+=part.length; } return result;
  };
  const der = (tag,body) => {
    const n=body.length; let length;
    if (n<128) length=Uint8Array.of(n);
    else { const octets=[]; for(let x=n;x>0;x>>>=8) octets.unshift(x&255); length=Uint8Array.of(128|octets.length,...octets); }
    return join(Uint8Array.of(tag),length,body);
  };
  const rsaAlgorithm=Uint8Array.of(0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x01,0x05,0x00);
  return der(0x30,join(Uint8Array.of(0x02,0x01,0x00),rsaAlgorithm,der(0x04,bytes)));
}
export async function githubWake(config, nonce, fetcher = fetch) {
  let key;
  try {
    const der = privateKeyDer(config.key);
    key = await crypto.subtle.importKey("pkcs8",der,{ name:"RSASSA-PKCS1-v1_5",hash:"SHA-256" },false,["sign"]);
  } catch { throw Error("key_import"); }
  const now = Math.floor(Date.now()/1000);
  const unsigned = json64({alg:"RS256",typ:"JWT"}) + "." + json64({iat:now-60,exp:now+480,iss:config.app});
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(unsigned));
  const jwt = unsigned + "." + encode(new Uint8Array(signature));
  async function call(path, token, method="GET", body) {
    const stage = path.startsWith("/app/installations/") ? "token" : path.includes("/pulls/") ? "pr" : path.includes("/comments") ? (method === "POST" ? "post" : "comments") : "repo";
    let response;
    try { response = await fetcher(api+path,{method,signal:AbortSignal.timeout(12000),headers:{
      Accept:"application/vnd.github+json",Authorization:"Bearer "+token,
      "X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"
    },...(body ? {body:JSON.stringify(body)} : {})});
    } catch { throw Error("github_"+stage+"_network"); }
    if (!response.ok) {
      if (response.status === 403) {
        const detail = await response.json().catch(() => ({}));
        const msg = String(detail.message || "");
        const reason = /resource not accessible by integration/i.test(msg) ? "permission" :
          /rate limit|abuse|spam|secondary/i.test(msg) ? "rate" :
          /locked|archived|disabled/i.test(msg) ? "locked" :
          /saml|sso/i.test(msg) ? "sso" : "other";
        throw Error("github_"+stage+"_403_"+reason);
      }
      throw Error("github_"+stage+"_"+response.status);
    }
    return response.json();
  }
  let token;
  try {
    token = await call("/app/installations/"+config.installation+"/access_tokens",jwt,"POST",{
      repositories:["capsule-call-agent-coordination"],permissions:{pull_requests:"write"}
    });
  } catch (error) {
    if (error?.message !== "github_token_422") throw error;
    // Inspect the installation using the app JWT. Never log the JWT or response body.
    let installation;
    try {
      const response = await fetcher(api+"/app/installations/"+config.installation,{
        signal:AbortSignal.timeout(12000),headers:{Accept:"application/vnd.github+json",Authorization:"Bearer "+jwt,"X-GitHub-Api-Version":"2022-11-28"}
      });
      if (response.ok) installation = await response.json();
    } catch { /* keep the original error if inspection is unavailable */ }
    const level = value => ["read","write","admin"].includes(value) ? value : "none";
    if (installation) {
      const diagnostic = "github_installation_pr_"+level(installation.permissions?.pull_requests)+
        "_issues_"+level(installation.permissions?.issues)+
        (installation.suspended_at ? "_suspended" : "");
      console.error("dot_wake_installation:"+diagnostic);
    }
    throw error;
  }
  if (!token.token) throw Error("github_unavailable");
  const base = "/repos/"+repo;
  const repository = await call(base,token.token);
  const pr = await call(base+"/pulls/"+config.pr,token.token);
  if (!repository.private || pr.state !== "open" || !pr.draft || pr.head?.ref !== "dot-wake-only")
    throw Error("unsafe_wake_target");
  const body = wakeBody(nonce);
  // Reconcile a successful POST whose response was lost before retrying.
  for (let page=1;page<=10;page++) {
    const comments = await call(base+"/issues/"+config.pr+"/comments?per_page=100&page="+page,token.token);
    if (comments.some(c => c.body===body && String(c.performed_via_github_app?.id)===String(config.app))) return;
    if (comments.length<100) {
      const posted = await call(base+"/issues/"+config.pr+"/comments",token.token,"POST",{body});
      if (String(posted.performed_via_github_app?.id)!==String(config.app)) throw Error("unexpected_github_actor");
      return;
    }
  }
  throw Error("wake_history_limit");
}
export async function drainWakes(admin, config) {
  if (!config) return;
  const {data,error} = await admin.rpc("crm_dot_claim_wakes");
  if (error) throw Error("wake_claim_failed");
  for (const row of data || []) {
    let ok=false;
    try { await githubWake(config,row.nonce); ok=true; } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const safe = /^(github_(token|pr|comments|post|repo)_([1-5][0-9]{2}(_(permission|rate|locked|sso|other))?|network)|key_import|unsafe_wake_target|unexpected_github_actor|wake_history_limit|invalid_nonce|github_unavailable)$/.test(message) ? message : "unexpected";
      console.error("dot_wake_delivery_failed:"+safe);
    }
    const result = await admin.rpc("crm_dot_finish_wake",{p_message:row.message_id,p_ok:ok});
    if (result.error) throw Error("wake_finish_failed");
  }
}


