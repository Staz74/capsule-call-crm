import test from "node:test";
import assert from "node:assert/strict";
import { dotAuthorIdentity } from "../supabase/functions/_shared/dot-operations.mjs";

test("private inbox authors have stable distinct references and current server scopes", async () => {
  const anna = "00000000-0000-4000-8000-000000000001";
  const myriam = "00000000-0000-4000-8000-000000000002";
  const a = { enabled: true, role_at_grant: "chef_plateau", topics: ["quality","performance","attendance"] };
  const m = { enabled: true, role_at_grant: "responsable_formation", topics: ["quality","performance","training"] };
  const first = await dotAuthorIdentity(anna, a);
  assert.equal(first.authorRef, (await dotAuthorIdentity(anna, a)).authorRef);
  assert.notEqual(first.authorRef, (await dotAuthorIdentity(myriam, m)).authorRef);
  assert.deepEqual(first.authorScopes, ["attendance","performance","quality"]);
  assert.deepEqual((await dotAuthorIdentity(myriam, m)).authorScopes, ["performance","quality","training"]);
  assert.equal(await dotAuthorIdentity(anna, { ...a, enabled: false }), null);
  assert.equal(await dotAuthorIdentity("display name", a), null);
  assert.ok(!JSON.stringify(first).includes(anna));
});
