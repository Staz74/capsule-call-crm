import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../src/auth.js", import.meta.url), "utf8");
const section = source.slice(source.indexOf("  let accountAccessFlight = null,"), source.indexOf("  async function pollRemoteCollaboratorChanges("));
function fixture({ role = "rh", credential = null, serverRole = role, serverCredential = credential, access = { moduleAccess: { rh: ["recruitment"] } } } = {}) {
  const events = [], storage = new Map([["capsule_appPermissions", "{}"]]);
  const context = {
    currentUser: { id: "test-user" }, currentProfile: { role, credentials_updated_at: credential }, cloudReady: true,
    client: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id:"test-user", role:serverRole, is_active:true, credentials_updated_at:serverCredential } }) }) }) }),
      rpc: async () => { events.push("rpc"); return { data: access }; },
      auth: { signOut: async () => events.push("signout") }
    },
    window: { refreshAppPermissions: () => {} },
    localStorage: { getItem: key => storage.get(key) },
    storedOriginal: { call: (_, key, value) => storage.set(key, value) },
    applyPermissions: role => events.push("apply:" + role),
    scheduleRemoteStateRefresh: key => events.push("refresh:" + key),
    pauseCloudForSessionIssue: () => events.push("paused"),
    console
  };
  vm.runInNewContext(section + "\nthis.refresh = refreshMyAccountAccess;", context);
  return { context, events, storage };
}
test("a changed role access is applied and reloaded once", async () => {
  const f = fixture();
  assert.equal(await f.context.refresh(), true);
  assert.deepEqual(f.events, ["rpc", "apply:rh", "refresh:*"]);
  assert.match(f.storage.get("capsule_appPermissions"), /recruitment/);
  assert.equal(await f.context.refresh(), false);
  assert.deepEqual(f.events, ["rpc", "apply:rh", "refresh:*", "rpc"]);
});
test("a password reset ends the old local session", async () => {
  const f = fixture({ serverCredential: "new-revision" });
  assert.equal(await f.context.refresh(), true);
  assert.deepEqual(f.events, ["paused", "signout"]);
});
test("a changed account role requires a new session", async () => {
  const f = fixture({ serverRole: "imperator" });
  assert.equal(await f.context.refresh(), true);
  assert.deepEqual(f.events, ["paused", "signout"]);
});
test("administrator does not request another role's permissions", async () => {
  const f = fixture({ role: "admin" });
  assert.equal(await f.context.refresh(), false);
  assert.deepEqual(f.events, []);
});
