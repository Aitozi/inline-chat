import assert from "node:assert/strict";
import test from "node:test";
import { isCommentOutdated, locateCommentInDiff } from "../public/comment-location.js";

const diffFiles = [{
  path: "alpha.js",
  hunks: [{
    lines: [
      { type: "add", newLine: 2, content: "export const alpha = 2;" },
      { type: "add", newLine: 3, content: "export const enabled = true;" },
    ],
  }],
}];

test("anchors a file summary comment at its generated line even when its excerpt spans multiple changes", () => {
  assert.deepEqual(
    locateCommentInDiff(diffFiles, {
      kind: "file-summary",
      filePath: "alpha.js",
      startLine: 2,
      selectedText: "+export const alpha = 2;\n+ +export const enabled = true;",
    }),
    { lineNumber: 2 },
  );
});

test("keeps a file summary visible when the review target advances but its anchor remains in the diff", () => {
  assert.equal(isCommentOutdated({ kind: "file-summary", targetChanged: true }, { lineNumber: 2 }), false);
  assert.equal(isCommentOutdated({ kind: "question", targetChanged: true }, { lineNumber: 2 }), true);
});
