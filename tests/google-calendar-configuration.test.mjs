import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const source = readFileSync(new URL("../supabase/functions/google-calendar/index.ts", import.meta.url), "utf8");
const config = source.slice(source.indexOf('const url ='), source.indexOf('const appUrl ='));
function evaluate(env) {
  return vm.runInNewContext(config + "\nJSON.stringify({redirectUri, missingGoogleConfig})", {
    Deno: {env: {get: key => env[key]}}, console: {warn() {}}, URL
  });
}
test("Google callback defaults to the deployed Edge endpoint", () => {
  const result = JSON.parse(evaluate({SUPABASE_URL:"https://example.supabase.co/", GOOGLE_OAUTH_CLIENT_ID:"test", GOOGLE_OAUTH_CLIENT_SECRET:"test"}));
  assert.equal(result.redirectUri,"https://example.supabase.co/functions/v1/google-calendar");
  assert.deepEqual(result.missingGoogleConfig,[]);
});
test("custom callback is preserved and missing keys are named without values", () => {
  const result = JSON.parse(evaluate({SUPABASE_URL:"https://example.supabase.co", GOOGLE_OAUTH_REDIRECT_URI:"https://example.com/callback"}));
  assert.equal(result.redirectUri,"https://example.com/callback");
  assert.deepEqual(result.missingGoogleConfig,["GOOGLE_OAUTH_CLIENT_ID","GOOGLE_OAUTH_CLIENT_SECRET"]);
});
test("configuration details are returned only after calendar authorization", () => {
  const handler = source.slice(source.indexOf("Deno.serve"));
  assert.ok(handler.indexOf("await caller(req)") < handler.indexOf('if (action === "start")'));
  assert.match(handler,/missing: missingGoogleConfig/);
});
