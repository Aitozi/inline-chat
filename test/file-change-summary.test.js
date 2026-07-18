import assert from "node:assert/strict";
import test from "node:test";

import { formatChangedLineSummary } from "../public/file-change-summary.js";

test("shows added and removed line counts", () => {
  assert.deepEqual(
    formatChangedLineSummary({
      additions: 3,
      deletions: 1,
      hunks: [{
        lines: [
          { type: "delete", oldLine: 14 },
          { type: "add", newLine: 14 },
          { type: "add", newLine: 15 },
          { type: "add", newLine: 23 },
        ],
      }],
    }),
    {
      label: "+3 −1",
      title: "3 lines added, 1 line removed",
    },
  );
});

test("shows the added line count for a new file", () => {
  assert.deepEqual(
    formatChangedLineSummary({
      status: "added",
      additions: 83,
      hunks: [{ lines: [{ type: "add", newLine: 1 }, { type: "add", newLine: 2 }] }],
    }),
    { label: "+83", title: "83 lines added" },
  );
});

test("shows only the removed line count for a deleted file", () => {
  assert.deepEqual(
    formatChangedLineSummary({ status: "deleted", additions: 0, deletions: 12 }),
    { label: "−12", title: "12 lines removed" },
  );
});

test("omits a summary when a file has no changed lines", () => {
  assert.equal(formatChangedLineSummary({ hunks: [] }), null);
});
