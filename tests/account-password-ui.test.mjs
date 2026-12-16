import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("salary password reset requires verified administrator",()=>{
  const edge=read("supabase/functions/manage-accounts/index.ts");
  assert.match(edge,/body\.action === "salary-access-reset" && \(profile\.role !== "admin" \|\| user\.app_metadata\?\.role !== "admin"\)/);
  assert.match(edge,/profile\.role !== "admin" \|\| user\.app_metadata\?\.role !== "admin"/);
});
test("password UI masks new values and clears the dialog on close",()=>{
  const ui=read("src/account-password-ui.js");
  assert.match(ui,/type="password"/);
  assert.match(ui,/input\.value="";dialog\.remove\(\)/);
  assert.doesNotMatch(ui,/localStorage|sessionStorage/);
  assert.doesNotMatch(read("src/auth.js"),/issuedSalaryPasswords/);
});
