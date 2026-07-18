import assert from "node:assert/strict";
import test from "node:test";

import { normalizeStructuredMessageText } from "../public/message-format.js";

test("normalizes literal newline escapes in Codex replies", () => {
  assert.equal(
    normalizeStructuredMessageText("Summary.\\n\\n1. First item\\n2. Second item"),
    "Summary.\n\n1. First item\n2. Second item",
  );
});

test("preserves existing line breaks", () => {
  assert.equal(
    normalizeStructuredMessageText("Summary.\n\n1. First item"),
    "Summary.\n\n1. First item",
  );
});
