import assert from "node:assert/strict";
import test from "node:test";

import { getReplyDraft, normalizeReplyDraft, saveReplyDraft } from "../public/reply-draft.js";

test("keeps a reply draft and cursor range for its comment", () => {
  assert.deepEqual(
    normalizeReplyDraft({ commentId: "comment-1", body: "Draft reply", selectionStart: 2, selectionEnd: 7 }),
    { commentId: "comment-1", body: "Draft reply", selectionStart: 2, selectionEnd: 7 },
  );
});

test("clamps a restored cursor range to the reply body", () => {
  assert.deepEqual(
    normalizeReplyDraft({ commentId: "comment-1", body: "Draft", selectionStart: 2, selectionEnd: 99 }),
    { commentId: "comment-1", body: "Draft", selectionStart: 2, selectionEnd: 5 },
  );
});

test("retains an input draft even after the textarea temporarily loses focus", () => {
  const drafts = new Map();
  saveReplyDraft(drafts, { commentId: "comment-1", body: "Still typing", selectionStart: 12, selectionEnd: 12 });
  assert.deepEqual(
    getReplyDraft(drafts, "comment-1"),
    { commentId: "comment-1", body: "Still typing", selectionStart: 12, selectionEnd: 12 },
  );
});
