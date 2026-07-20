import assert from "node:assert/strict";
import test from "node:test";

import { shouldNotifyPendingCodexComment } from "../server/index.js";

const now = Date.now();

test("retries a queued Codex notification after the retry window", () => {
  assert.equal(
    shouldNotifyPendingCodexComment({
      thread: [{ author: "user", codexNotification: { status: "queued", createdAt: new Date(now - 5 * 60 * 1000).toISOString() } }],
    }, now),
    true,
  );
});

test("does not duplicate a freshly queued Codex notification", () => {
  assert.equal(
    shouldNotifyPendingCodexComment({
      thread: [{ author: "user", codexNotification: { status: "queued", createdAt: new Date(now - 1_000).toISOString() } }],
    }, now),
    false,
  );
});
