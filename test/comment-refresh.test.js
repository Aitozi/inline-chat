import assert from "node:assert/strict";
import test from "node:test";

import { shouldDeferCommentRefresh } from "../public/comment-refresh.js";

test("defers a polling refresh while the user is editing a comment", () => {
  assert.equal(shouldDeferCommentRefresh({ isEditing: true }), true);
});

test("allows an explicit refresh even while the user is editing", () => {
  assert.equal(shouldDeferCommentRefresh({ isEditing: true, force: true }), false);
});

test("renders normally when no comment editor is active", () => {
  assert.equal(shouldDeferCommentRefresh({ isEditing: false }), false);
});
