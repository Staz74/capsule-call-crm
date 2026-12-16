import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("creating a library training opens the existing editor", async () => {
  const source=await readFile(new URL("../src/quality-training.js",import.meta.url),"utf8");
  assert.match(source,/if\(nw\)\{if\(!canManage\(\)\)return;editorId="new";/);
  assert.match(source,/if\(editorId!==""\s*\)\{renderLibraryEditor\(host\);return\}/);
});
