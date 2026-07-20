import assert from "node:assert/strict";
import test from "node:test";

import { codexThreadUrl } from "../public/codex-thread-link.js";

test("builds a Codex deep link for a review session thread", () => {
  assert.equal(
    codexThreadUrl("019f7576-d96f-7f33-b492-77dcf9fd27a8"),
    "codex://threads/019f7576-d96f-7f33-b492-77dcf9fd27a8",
  );
});

test("does not create a deep link without a thread id", () => {
  assert.equal(codexThreadUrl(""), null);
});
