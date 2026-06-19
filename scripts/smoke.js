import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { startServer } from "../server/index.js";
import {
  addReply,
  changeStatus,
  createComment,
  deleteComment,
  commentsStoragePath,
  listComments,
  normalizeReviewTarget,
  recordCodexNotification,
  resolveRepoRoot,
  updateMessage,
} from "../src/comments.js";
import { buildCodexCommentPrompt, createCodexNotifier, resolveCodexBin } from "../src/codex-notifier.js";
import { getReviewDiff, getReviewRefs, listRepoFiles, readTextFile, searchBranches } from "../src/git.js";
import { getPaperReviewFiles, importPdfPaper, readPaperMarkdown } from "../src/papers.js";
import { createReviewSession, getReviewSession, listReviewSessions, migrateLegacyCommentsToSessions } from "../src/sessions.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-"));
const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-other-"));
const originalPath = process.env.PATH;
const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "inline-chat",
  GIT_AUTHOR_EMAIL: "inline-chat@example.com",
  GIT_COMMITTER_NAME: "inline-chat",
  GIT_COMMITTER_EMAIL: "inline-chat@example.com",
};

function queueCodexResponse(proc, response) {
  setImmediate(() => {
    proc.stdout.emit("data", `${JSON.stringify(response)}\n`);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, message, { timeoutMs = 1000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(intervalMs);
  }
  assert.fail(message);
}

execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
fs.writeFileSync(path.join(dir, "sample.js"), "const value = 1;\nconsole.log(value);\n", "utf8");
execFileSync("git", ["add", "sample.js"], { cwd: dir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "Add sample"], {
  cwd: dir,
  env: gitEnv,
  stdio: "ignore",
});
const initialCommit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: dir,
  encoding: "utf8",
}).trim();
fs.writeFileSync(path.join(dir, "sample.js"), "const value = 2;\nconsole.log(value);\n", "utf8");
const defaultBranch = execFileSync("git", ["branch", "--show-current"], {
  cwd: dir,
  encoding: "utf8",
}).trim();
execFileSync("git", ["update-ref", `refs/remotes/origin/${defaultBranch}`, "HEAD"], {
  cwd: dir,
  stdio: "ignore",
});
execFileSync("git", ["remote", "add", "origin", "ssh://example.invalid/slow/repo.git"], {
  cwd: dir,
  stdio: "ignore",
});

execFileSync("git", ["init"], { cwd: otherDir, stdio: "ignore" });
fs.writeFileSync(path.join(otherDir, "other.js"), "const other = 1;\n", "utf8");
execFileSync("git", ["add", "other.js"], { cwd: otherDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "Add other"], {
  cwd: otherDir,
  env: gitEnv,
  stdio: "ignore",
});
fs.writeFileSync(path.join(otherDir, "other.js"), "const other = 2;\n", "utf8");

const gitWrapperDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-git-"));
const gitWrapper = path.join(gitWrapperDir, "git");
const fakeCodexDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-codex-"));
const fakeCodex = path.join(fakeCodexDir, "codex");
const appScript = fs.readFileSync(path.resolve("public/app.js"), "utf8");
const appHtml = fs.readFileSync(path.resolve("public/index.html"), "utf8");
const appStyles = fs.readFileSync(path.resolve("public/styles.css"), "utf8");
const serverScript = fs.readFileSync(path.resolve("server/index.js"), "utf8");
assert.equal(fs.existsSync(path.resolve("public/rust-file-icon.png")), true);
assert.match(appScript, /rust-file-icon\.png/);
assert.match(appScript, /label: "Hide unmodified lines"/);
assert.doesNotMatch(appScript, /function renderExpandedFold[\s\S]*label: `\$\{count\} unmodified/);
assert.match(appScript, /file\.lineCount - previousNewLine/);
assert.match(appScript, /renderFoldRow\(file, previousOldLine \+ 1, previousNewLine \+ 1, trailingGap\)/);
assert.match(appScript, /addEventListener\("scroll", scheduleActiveFileFromScroll, \{ passive: true \}\)/);
assert.match(appScript, /requestAnimationFrame\(\(\) => \{\s*activeFileScrollFrame = null;\s*updateActiveFileFromScroll\(\);/);
assert.match(appStyles, /content-visibility: auto;/);
assert.match(appStyles, /contain-intrinsic-size: auto 18px;/);
assert.match(appStyles, /\.diff-line \{\s+display: grid;[\s\S]*?min-width: max-content;/);
assert.match(appStyles, /\.diff-file-body \{[\s\S]*?min-width: max-content;/);
assert.match(appStyles, /\.editor \{[\s\S]*?container-type: inline-size;/);
assert.match(appStyles, /\.diff-line > \.line-comments \{[\s\S]*?position: sticky;[\s\S]*?max-width:/);
assert.match(appScript, /async function refreshCommentsOnly/);
assert.match(appScript, /await refreshCommentsOnly\(\{ preserveScroll: true \}\);/);
assert.doesNotMatch(appScript, /await refresh\(\{ preserveScroll: true \}\);\s*handleCodexNotification/);
assert.doesNotMatch(appScript, /await refresh\(\);\s*scrollToLineWhenReady/);
assert.doesNotMatch(appScript, /replaceChildren\(\.\.\.forms\)/);
assert.match(appScript, /querySelectorAll\(":scope > \.comment-card"\)/);
assert.match(appScript, /hasLaterCodexReply/);
assert.match(appScript, /Queued for Codex/);
assert.match(appScript, /MESSAGE_COLLAPSE_CHAR_THRESHOLD/);
assert.match(appScript, /state\.expandedMessages/);
assert.match(appScript, /data-action": "toggle-message-collapse"/);
assert.match(appStyles, /\.message-body\.is-collapsed/);
assert.match(appStyles, /\.message-collapse-button/);
assert.doesNotMatch(appScript, /shortId\(notification\.turnId\)/);
assert.match(serverScript, /CODEX_RENOTIFY_AFTER_MS = 5 \* 60 \* 1000/);
assert.doesNotMatch(appHtml, /codexThreadForm|Codex Thread|Bind/);
assert.match(appScript, /handleCodeFindShortcut/);
assert.match(appScript, /renderCodeSearchMarks/);
assert.match(appScript, /findCodeButton/);
const preloadScript = fs.readFileSync(path.resolve("electron/preload.cjs"), "utf8");
assert.match(preloadScript, /onFindCode/);
const helpOutput = execFileSync(process.execPath, [
  path.resolve("bin/inline-chat.js"),
  "help",
], { encoding: "utf8" });
assert.match(helpOutput, /inline-chat service start/);
assert.match(helpOutput, /inline-chat service status/);
fs.writeFileSync(
  gitWrapper,
  `#!/usr/bin/env sh
case " $* " in
  *" fetch "*|*" ls-remote "*)
    echo "unexpected remote git command: $*" >&2
    exit 91
    ;;
esac
exec "${realGit}" "$@"
`,
  "utf8",
);
fs.chmodSync(gitWrapper, 0o755);
fs.writeFileSync(fakeCodex, "#!/usr/bin/env sh\n", "utf8");
fs.chmodSync(fakeCodex, 0o755);
assert.equal(resolveCodexBin({
  env: { PATH: "/usr/bin:/bin" },
  fallbackBins: [fakeCodex],
}), fakeCodex);
assert.equal(resolveCodexBin({
  env: { PATH: fakeCodexDir },
  fallbackBins: [],
}), fakeCodex);

const codexRpcCalls = [];
const resumedFallbackThreads = [];
const fallbackNotifier = createCodexNotifier({
  codexBin: fakeCodex,
  requestTimeoutMs: 1000,
  spawnImpl: () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      writable: true,
      write(chunk) {
        for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
          const message = JSON.parse(line);
          if (!message.id) continue;
          codexRpcCalls.push(message);
          if (message.method === "thread/resume" && message.params.threadId === "dead-thread") {
            queueCodexResponse(proc, { id: message.id, error: { message: "Thread not found" } });
          } else if (message.method === "thread/start") {
            queueCodexResponse(proc, { id: message.id, result: { thread: { id: "fresh-thread" } } });
          } else if (message.method === "turn/start") {
            queueCodexResponse(proc, { id: message.id, result: { turn: { id: "fresh-turn" } } });
          } else {
            queueCodexResponse(proc, { id: message.id, result: {} });
          }
        }
      },
    };
    proc.kill = () => proc.emit("close", null, "SIGTERM");
    return proc;
  },
  log: () => {},
});
const fallbackNotification = await fallbackNotifier.notifyCommentReply({
  threadId: "dead-thread",
  repoRoot: dir,
  session: { id: "fallback-session", reviewTarget: { mode: "working" } },
  comment: {
    id: "fallback-comment",
    sessionId: "fallback-session",
    intent: "question",
    filePath: "sample.js",
    startLine: 1,
    thread: [{ author: "user", body: "retry this" }],
  },
  onThreadStarted: (threadId) => resumedFallbackThreads.push(threadId),
});
assert.equal(fallbackNotification.threadId, "fresh-thread");
assert.equal(fallbackNotification.turnId, "fresh-turn");
assert.deepEqual(
  codexRpcCalls.map((call) => call.method),
  ["initialize", "thread/resume", "thread/start", "turn/start"],
);
assert.deepEqual(resumedFallbackThreads, ["fresh-thread"]);
fallbackNotifier.shutdown();
process.env.PATH = `${gitWrapperDir}${path.delimiter}${originalPath}`;

const queuedRpcCalls = [];
let releaseFirstQueuedTurn;
const firstQueuedTurnCompleted = new Promise((resolve) => {
  releaseFirstQueuedTurn = resolve;
});
const queuedNotifier = createCodexNotifier({
  codexBin: fakeCodex,
  requestTimeoutMs: 1000,
  spawnImpl: () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      writable: true,
      write(chunk) {
        for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
          const message = JSON.parse(line);
          if (!message.id) continue;
          queuedRpcCalls.push(message);
          if (message.method === "thread/start") {
            queueCodexResponse(proc, { id: message.id, result: { thread: { id: "queued-thread" } } });
          } else if (message.method === "turn/start") {
            queueCodexResponse(proc, { id: message.id, result: { turn: { id: `queued-turn-${queuedRpcCalls.filter((call) => call.method === "turn/start").length}` } } });
          } else {
            queueCodexResponse(proc, { id: message.id, result: {} });
          }
        }
      },
    };
    proc.kill = () => proc.emit("close", null, "SIGTERM");
    return proc;
  },
  log: () => {},
});
const queuedComment = (id, body) => ({
  id,
  sessionId: "queued-session",
  intent: "task",
  filePath: "sample.js",
  startLine: 1,
  thread: [{ author: "user", body }],
});
const firstQueuedNotify = queuedNotifier.notifyCommentReply({
  repoRoot: dir,
  session: { id: "queued-session", reviewTarget: { mode: "working" } },
  comment: queuedComment("queued-comment-1", "first"),
  waitUntilComplete: () => firstQueuedTurnCompleted,
});
await waitFor(
  () => queuedRpcCalls.filter((call) => call.method === "turn/start").length === 1,
  "first queued Codex notification should start",
);
const secondQueuedNotify = queuedNotifier.notifyCommentReply({
  threadId: "queued-thread",
  repoRoot: dir,
  session: { id: "queued-session", reviewTarget: { mode: "working" } },
  comment: queuedComment("queued-comment-2", "second"),
});
await sleep(30);
assert.equal(
  queuedRpcCalls.filter((call) => call.method === "turn/start").length,
  1,
  "second Codex notification must wait for the first comment to complete",
);
releaseFirstQueuedTurn();
await Promise.all([firstQueuedNotify, secondQueuedNotify]);
assert.equal(
  queuedRpcCalls.filter((call) => call.method === "turn/start").length,
  2,
  "queued Codex notification should start after the previous comment completes",
);
queuedNotifier.shutdown();

assert.equal(fs.realpathSync(resolveRepoRoot(dir)), fs.realpathSync(dir));
assert.deepEqual(listRepoFiles(dir), ["sample.js"]);
assert.equal(readTextFile(dir, "sample.js").includes("console.log"), true);
assert.deepEqual(listRepoFiles(dir, { mode: "base", base: defaultBranch }), ["sample.js"]);
assert.equal(readTextFile(dir, "sample.js", { mode: "commit", commit: "HEAD" }).includes("value = 1"), true);
const refs = getReviewRefs(dir);
assert.equal(refs.commits.length, 1);
assert.equal(refs.branches.includes(defaultBranch), true);
assert.equal(refs.branches.includes(`origin/${defaultBranch}`), false);
assert.deepEqual(searchBranches(dir, `origin/${defaultBranch}`), []);
const diff = getReviewDiff(dir, { mode: "base", base: defaultBranch });
assert.equal(diff.length, 1);
assert.equal(diff[0].path, "sample.js");
assert.equal(diff[0].additions, 1);
assert.equal(diff[0].deletions, 1);
assert.equal(diff[0].hunks[0].lines.some((line) => line.type === "add" && line.newLine === 1), true);
assert.equal(getReviewDiff(dir, { mode: "base", base: `origin/${defaultBranch}` }).length, 1);

const advancedBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-advanced-base-"));
execFileSync("git", ["init"], { cwd: advancedBaseDir, stdio: "ignore" });
fs.writeFileSync(path.join(advancedBaseDir, "base.txt"), "base\n", "utf8");
execFileSync("git", ["add", "base.txt"], { cwd: advancedBaseDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "base"], { cwd: advancedBaseDir, env: gitEnv, stdio: "ignore" });
const advancedBaseBranch = execFileSync("git", ["branch", "--show-current"], {
  cwd: advancedBaseDir,
  encoding: "utf8",
}).trim();
execFileSync("git", ["branch", "feature"], { cwd: advancedBaseDir, stdio: "ignore" });
fs.writeFileSync(path.join(advancedBaseDir, "target-only.txt"), "target\n", "utf8");
execFileSync("git", ["add", "target-only.txt"], { cwd: advancedBaseDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "advance target"], { cwd: advancedBaseDir, env: gitEnv, stdio: "ignore" });
execFileSync("git", ["switch", "feature"], { cwd: advancedBaseDir, stdio: "ignore" });
fs.writeFileSync(path.join(advancedBaseDir, "feature.txt"), "feature\n", "utf8");
execFileSync("git", ["add", "feature.txt"], { cwd: advancedBaseDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "feature"], { cwd: advancedBaseDir, env: gitEnv, stdio: "ignore" });
assert.deepEqual(listRepoFiles(advancedBaseDir, { mode: "base", base: advancedBaseBranch }), ["feature.txt"]);
assert.deepEqual(getReviewDiff(advancedBaseDir, { mode: "base", base: advancedBaseBranch }).map((file) => file.path), ["feature.txt"]);
assert.equal(normalizeReviewTarget(advancedBaseDir, { mode: "base", base: advancedBaseBranch }).baseCommit, execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], {
  cwd: advancedBaseDir,
  encoding: "utf8",
}).trim());

const comment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: defaultBranch }),
  intent: "task",
  body: "Please rename this.",
});
const otherTargetComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  reviewTarget: { mode: "base", base: "missing-branch" },
  body: "Different review target.",
});
const legacyTargetComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  reviewTarget: { mode: "base", base: defaultBranch },
  body: "Legacy review target.",
});
const deletedComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: defaultBranch }),
  body: "Delete this.",
});
deleteComment(dir, deletedComment.id);
const commentsFile = path.join(dir, ".git", "inline-chat", "comments.jsonl");
fs.writeFileSync(
  commentsFile,
  fs.readFileSync(commentsFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const event = JSON.parse(line);
      if (event.type === "comment_created" && event.comment.id === legacyTargetComment.id) {
        event.comment.reviewTarget = { mode: "base", base: defaultBranch };
      }
      return JSON.stringify(event);
    })
    .join("\n") + "\n",
  "utf8",
);
assert.deepEqual(
  new Set(listComments(dir, { reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: defaultBranch }) }).map((item) => item.id)),
  new Set([comment.id, legacyTargetComment.id]),
);
assert.throws(() => deleteComment(dir, deletedComment.id), /Comment not found/);
assert.equal(listComments(dir, { reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: "missing-branch" }) })[0].id, otherTargetComment.id);
changeStatus(dir, otherTargetComment.id, "resolved");
changeStatus(dir, legacyTargetComment.id, "resolved");
assert.equal(fs.existsSync(path.join(dir, ".git", "inline-chat", "comments.jsonl")), true);
assert.equal(fs.existsSync(path.join(dir, ".inline-review")), false);
const watchOutput = execFileSync(process.execPath, [
  path.resolve("bin/inline-chat.js"),
  "comments",
  "watch",
  "--repo",
  dir,
  "--once",
  "--include-existing",
  "--json",
], { encoding: "utf8" });
const pendingComments = JSON.parse(watchOutput);
assert.equal(pendingComments.length, 1);
assert.equal(pendingComments[0].id, comment.id);
const repliedComment = addReply(dir, comment.id, { body: "Renamed locally.", author: "codex" });
let updatedComment = updateMessage(dir, comment.id, { body: "Renamed locally.\nValidated with smoke.", messageId: repliedComment.thread.at(-1)?.id });
assert.equal(updatedComment.thread.at(-1).body, "Renamed locally.\nValidated with smoke.");
updatedComment = updateMessage(dir, comment.id, { body: "Renamed locally.\nValidated with smoke again." });
assert.equal(updatedComment.thread.at(-1).body, "Renamed locally.\nValidated with smoke again.");
const notificationComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  body: "Notify Codex for this.",
});
recordCodexNotification(dir, notificationComment.id, {
  ok: false,
  threadId: "019e-test-thread",
  error: "codex app-server exited",
});
const notificationState = listComments(dir).find((item) => item.id === notificationComment.id);
assert.equal(notificationState.thread.at(-1).codexNotification.status, "failed");
assert.equal(notificationState.thread.at(-1).codexNotification.error, "codex app-server exited");
assert.equal(notificationState.pendingCodex, null);
changeStatus(dir, notificationComment.id, "resolved");
const afterReplyWatchOutput = execFileSync(process.execPath, [
  path.resolve("bin/inline-chat.js"),
  "comments",
  "watch",
  "--repo",
  dir,
  "--once",
  "--include-existing",
  "--json",
], { encoding: "utf8" });
assert.deepEqual(JSON.parse(afterReplyWatchOutput), []);
changeStatus(dir, comment.id, "resolved");

const comments = listComments(dir);
assert.equal(comments.length, 4);
const resolvedComment = comments.find((item) => item.id === comment.id);
assert.equal(resolvedComment.status, "resolved");
assert.equal(resolvedComment.thread.length, 2);
assert.equal(resolvedComment.intent, "task");
assert.equal(resolvedComment.reviewTarget.mode, "base");
assert.equal(resolvedComment.reviewTarget.base, defaultBranch);
execFileSync("git", ["add", "sample.js"], { cwd: dir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "Update sample"], {
  cwd: dir,
  env: gitEnv,
  stdio: "ignore",
});
const changedTargetComments = listComments(dir, { reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: defaultBranch }) });
const changedTargetComment = changedTargetComments.find((item) => item.id === comment.id);
const legacyChangedTargetComment = changedTargetComments.find((item) => item.id === legacyTargetComment.id);
assert.equal(changedTargetComment.targetChanged, true);
assert.equal(legacyChangedTargetComment.targetChanged, false);

const codexNotifications = [];
const server = await startServer({
  repoRoot: dir,
  port: 0,
  codexNotifier: {
    async notifyCommentReply(payload) {
      codexNotifications.push(payload);
      return { ok: true, threadId: payload.threadId || "019e-auto-thread", turnId: "turn-test" };
    },
  },
});
const address = server.address();
assert.equal(typeof address, "object");
const repoResponse = await fetch(`http://127.0.0.1:${address.port}/api/repo`);
assert.equal(repoResponse.ok, true);
const repoPayload = await repoResponse.json();
assert.equal(repoPayload.app, "inline-chat");
assert.equal(fs.realpathSync(repoPayload.repoRoot), fs.realpathSync(dir));
const paperEntryResponse = await fetch(`http://127.0.0.1:${address.port}/paper?repo=${encodeURIComponent(dir)}`);
assert.equal(paperEntryResponse.ok, true);
assert.match(await paperEntryResponse.text(), /id="paperImportForm"/);
const pdfJsResponse = await fetch(`http://127.0.0.1:${address.port}/vendor/pdfjs/pdf.mjs`);
assert.equal(pdfJsResponse.ok, true);
assert.equal(pdfJsResponse.headers.get("content-type"), "text/javascript; charset=utf-8");
assert.match(await pdfJsResponse.text(), /GlobalWorkerOptions/);
const resolveResponse = await fetch(`http://127.0.0.1:${address.port}/api/resolve-repo?repo=${encodeURIComponent(otherDir)}`);
assert.equal(resolveResponse.ok, true);
assert.equal(fs.realpathSync((await resolveResponse.json()).repoRoot), fs.realpathSync(otherDir));
const invalidResolveResponse = await fetch(`http://127.0.0.1:${address.port}/api/resolve-repo?repo=${encodeURIComponent(path.join(otherDir, "missing"))}`);
assert.equal(invalidResolveResponse.status, 500);
const otherRepoResponse = await fetch(`http://127.0.0.1:${address.port}/api/repo?repo=${encodeURIComponent(otherDir)}`);
const otherRepoPayload = await otherRepoResponse.json();
assert.equal(fs.realpathSync(otherRepoPayload.repoRoot), fs.realpathSync(otherDir));
const otherDiffResponse = await fetch(`http://127.0.0.1:${address.port}/api/review-diff?repo=${encodeURIComponent(otherDir)}&mode=working`);
const otherDiffPayload = await otherDiffResponse.json();
assert.deepEqual(otherDiffPayload.files.map((file) => file.path), ["other.js"]);
assert.equal(otherDiffPayload.files[0].lineCount, 1);
const tailFoldDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-tail-fold-"));
execFileSync("git", ["init"], { cwd: tailFoldDir, stdio: "ignore" });
fs.writeFileSync(
  path.join(tailFoldDir, "tail.txt"),
  Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n") + "\n",
  "utf8",
);
execFileSync("git", ["add", "tail.txt"], { cwd: tailFoldDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "tail base"], { cwd: tailFoldDir, env: gitEnv, stdio: "ignore" });
const tailFoldBaseBranch = execFileSync("git", ["branch", "--show-current"], {
  cwd: tailFoldDir,
  encoding: "utf8",
}).trim();
fs.writeFileSync(
  path.join(tailFoldDir, "tail.txt"),
  Array.from({ length: 30 }, (_, index) => index === 9 ? "line 10 changed" : `line ${index + 1}`).join("\n") + "\n",
  "utf8",
);
const tailFoldDiffResponse = await fetch(`http://127.0.0.1:${address.port}/api/review-diff?repo=${encodeURIComponent(tailFoldDir)}&mode=base&base=${encodeURIComponent(tailFoldBaseBranch)}`);
const tailFoldDiffPayload = await tailFoldDiffResponse.json();
const tailFoldFile = tailFoldDiffPayload.files[0];
assert.equal(tailFoldFile.lineCount, 30);
assert.equal(tailFoldFile.hunks.at(-1).lines.at(-1).newLine < tailFoldFile.lineCount, true);
const movingRefsDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-moving-refs-"));
execFileSync("git", ["init"], { cwd: movingRefsDir, stdio: "ignore" });
fs.writeFileSync(path.join(movingRefsDir, "moving.txt"), "base\n", "utf8");
execFileSync("git", ["add", "moving.txt"], { cwd: movingRefsDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "moving base"], { cwd: movingRefsDir, env: gitEnv, stdio: "ignore" });
const movingBaseBranch = execFileSync("git", ["branch", "--show-current"], {
  cwd: movingRefsDir,
  encoding: "utf8",
}).trim();
execFileSync("git", ["switch", "-c", "feature"], { cwd: movingRefsDir, stdio: "ignore" });
fs.writeFileSync(path.join(movingRefsDir, "moving.txt"), "feature\n", "utf8");
execFileSync("git", ["add", "moving.txt"], { cwd: movingRefsDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "moving feature"], { cwd: movingRefsDir, env: gitEnv, stdio: "ignore" });
const staleSession = createReviewSession(movingRefsDir, {
  reviewTarget: normalizeReviewTarget(movingRefsDir, { mode: "base", base: movingBaseBranch }),
  title: "Moving refs",
});
const staleHead = staleSession.reviewTarget.headCommit;
execFileSync("git", ["update-ref", `refs/heads/${movingBaseBranch}`, "HEAD"], { cwd: movingRefsDir, stdio: "ignore" });
const updatedBase = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: movingRefsDir,
  encoding: "utf8",
}).trim();
fs.writeFileSync(path.join(movingRefsDir, "moving.txt"), "feature again\n", "utf8");
execFileSync("git", ["add", "moving.txt"], { cwd: movingRefsDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "moving head"], { cwd: movingRefsDir, env: gitEnv, stdio: "ignore" });
const updatedHead = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: movingRefsDir,
  encoding: "utf8",
}).trim();
const movingSessionResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${encodeURIComponent(staleSession.id)}?repo=${encodeURIComponent(movingRefsDir)}`);
const movingSessionPayload = await movingSessionResponse.json();
assert.equal(movingSessionPayload.session.reviewTarget.baseCommit, updatedBase);
assert.equal(movingSessionPayload.session.reviewTarget.headCommit, updatedHead);
assert.notEqual(movingSessionPayload.session.reviewTarget.headCommit, staleHead);
const movingDiffResponse = await fetch(`http://127.0.0.1:${address.port}/api/review-diff?repo=${encodeURIComponent(movingRefsDir)}&session=${encodeURIComponent(staleSession.id)}`);
const movingDiffPayload = await movingDiffResponse.json();
assert.equal(movingDiffPayload.review.baseCommit, updatedBase);
assert.equal(movingDiffPayload.commits.current.sha, updatedHead);
assert.equal(movingDiffPayload.commits.base.sha, updatedBase);
const rangeDiffResponse = await fetch(`http://127.0.0.1:${address.port}/api/review-diff?mode=range&start=${encodeURIComponent(initialCommit)}&end=HEAD`);
const rangeDiffPayload = await rangeDiffResponse.json();
assert.equal(rangeDiffResponse.status, 400);
assert.equal(rangeDiffPayload.error, "Unsupported review mode: range");
const commentsResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?mode=base&base=${encodeURIComponent(defaultBranch)}`);
const commentsPayload = await commentsResponse.json();
assert.deepEqual(new Set(commentsPayload.comments.map((item) => item.id)), new Set([comment.id, legacyTargetComment.id]));
const allCommentsResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?mode=base&base=${encodeURIComponent(defaultBranch)}&scope=all`);
const allCommentsPayload = await allCommentsResponse.json();
assert.deepEqual(new Set(allCommentsPayload.comments.map((item) => item.id)), new Set([comment.id, otherTargetComment.id, legacyTargetComment.id, notificationComment.id]));
const apiDeleteComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  body: "Delete via API.",
});
const deleteResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments/${encodeURIComponent(apiDeleteComment.id)}`, {
  method: "DELETE",
});
assert.equal(deleteResponse.ok, true);
assert.equal(listComments(dir).some((item) => item.id === apiDeleteComment.id), false);
const firstSession = createReviewSession(dir, {
  reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: defaultBranch }),
  title: "First base review",
});
const secondSession = createReviewSession(dir, {
  reviewTarget: normalizeReviewTarget(dir, { mode: "base", base: defaultBranch }),
  title: "Second base review",
});
assert.equal(getReviewSession(dir, firstSession.id).title, "First base review");
assert.deepEqual(new Set(listReviewSessions(dir).map((session) => session.id)), new Set([firstSession.id, secondSession.id]));
const firstSessionComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  sessionId: firstSession.id,
  reviewTarget: firstSession.reviewTarget,
  body: "First session only.",
});
const secondSessionComment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  sessionId: secondSession.id,
  reviewTarget: secondSession.reviewTarget,
  body: "Second session only.",
});
assert.deepEqual(listComments(dir, { sessionId: firstSession.id }).map((item) => item.id), [firstSessionComment.id]);
assert.deepEqual(listComments(dir, { sessionId: secondSession.id }).map((item) => item.id), [secondSessionComment.id]);
execFileSync(process.execPath, [
  path.resolve("bin/inline-chat.js"),
  "comments",
  "reply",
  firstSessionComment.id,
  "--repo",
  dir,
  "--body",
  "First line\\n\\nSecond line",
], { encoding: "utf8" });
assert.equal(
  listComments(dir, { sessionId: firstSession.id })[0].thread.at(-1).body,
  "First line\n\nSecond line",
);
const sessionsResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(dir)}`);
const sessionsPayload = await sessionsResponse.json();
assert.equal(sessionsPayload.sessions.find((session) => session.id === firstSession.id).comments.open, 1);
assert.equal(sessionsPayload.sessions.find((session) => session.id === firstSession.id).baseCommitSummary.subject, "Update sample");
const promptTitleSession = createReviewSession(advancedBaseDir, {
  reviewTarget: normalizeReviewTarget(advancedBaseDir, { mode: "base", base: advancedBaseBranch }),
  title: "Repo: /tmp/repo Review session: prompt blob Review target: {\"mode\":\"base\"} Comment id: abc Selected text: very long raw Codex prompt",
});
const promptTitleSessionsResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(advancedBaseDir)}`);
const promptTitleSessionsPayload = await promptTitleSessionsResponse.json();
const promptTitleSessionPayload = promptTitleSessionsPayload.sessions.find((session) => session.id === promptTitleSession.id);
assert.match(promptTitleSessionPayload.reviewSummaryTitle, /^Update feature logic/);
assert.doesNotMatch(promptTitleSessionPayload.reviewSummaryTitle, /^Update .*\.txt/);
assert.doesNotMatch(promptTitleSessionPayload.reviewSummaryTitle, /Review session|Comment id|Selected text/);
const logicalSummaryDir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-chat-logical-summary-"));
execFileSync("git", ["init"], { cwd: logicalSummaryDir, stdio: "ignore" });
fs.mkdirSync(path.join(logicalSummaryDir, "src/catalog"), { recursive: true });
fs.mkdirSync(path.join(logicalSummaryDir, "src/row"), { recursive: true });
fs.writeFileSync(path.join(logicalSummaryDir, "src/catalog/core_options.rs"), "pub const LEGACY_TABLE_MODE: &str = \"legacy\";\n", "utf8");
fs.writeFileSync(path.join(logicalSummaryDir, "src/row/binary_row.rs"), "pub fn legacy_table_mode() -> bool { false }\n", "utf8");
execFileSync("git", ["add", "."], { cwd: logicalSummaryDir, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "base"], { cwd: logicalSummaryDir, env: gitEnv, stdio: "ignore" });
const logicalSummaryBaseBranch = execFileSync("git", ["branch", "--show-current"], {
  cwd: logicalSummaryDir,
  encoding: "utf8",
}).trim();
fs.writeFileSync(path.join(logicalSummaryDir, "src/catalog/core_options.rs"), [
  "pub const COLUMN_LEVEL_ALTER_TABLE_ENABLED: &str = \"column-level-alter-table.enabled\";",
  "pub const COLUMN_LEVEL_ALTER_TABLE_MODE: &str = \"column-level-alter-table.mode\";",
  "",
].join("\n"), "utf8");
fs.writeFileSync(path.join(logicalSummaryDir, "src/row/binary_row.rs"), [
  "pub fn column_level_alter_table_field_count() -> usize { 1 }",
  "pub fn column_level_alter_table_projected_row() -> bool { true }",
  "",
].join("\n"), "utf8");
const logicalSummarySession = createReviewSession(logicalSummaryDir, {
  reviewTarget: normalizeReviewTarget(logicalSummaryDir, { mode: "base", base: logicalSummaryBaseBranch }),
  title: "Files only title should be replaced",
});
const logicalSummaryResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(logicalSummaryDir)}`);
const logicalSummaryPayload = await logicalSummaryResponse.json();
const logicalSummarySessionPayload = logicalSummaryPayload.sessions.find((session) => session.id === logicalSummarySession.id);
assert.match(logicalSummarySessionPayload.reviewSummaryTitle, /^Update column-level alter table logic/);
assert.doesNotMatch(logicalSummarySessionPayload.reviewSummaryTitle, /core_options\.rs|binary_row\.rs|Update 2 files/);
const apiSessionResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({ reviewTarget: { mode: "working" }, title: "API working review" }),
  headers: { "content-type": "application/json" },
});
const apiSessionPayload = await apiSessionResponse.json();
assert.equal(apiSessionPayload.session.title, "API working review");
const sessionCommentsResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?repo=${encodeURIComponent(dir)}&session=${encodeURIComponent(firstSession.id)}&mode=base&base=${encodeURIComponent(defaultBranch)}`);
const sessionCommentsPayload = await sessionCommentsResponse.json();
assert.deepEqual(sessionCommentsPayload.comments.map((item) => item.id), [firstSessionComment.id]);
const refreshNotifyCommentResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({
    filePath: "sample.js",
    startLine: 1,
    sessionId: firstSession.id,
    reviewTarget: firstSession.reviewTarget,
    body: "Refresh should notify Codex.",
    notifyCodex: false,
  }),
  headers: { "content-type": "application/json" },
});
const refreshNotifyCommentPayload = await refreshNotifyCommentResponse.json();
assert.equal(refreshNotifyCommentResponse.ok, true);
assert.equal(codexNotifications.length, 0);
const refreshNotifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments/notify-pending?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({ sessionId: firstSession.id }),
  headers: { "content-type": "application/json" },
});
const refreshNotifyPayload = await refreshNotifyResponse.json();
assert.equal(refreshNotifyResponse.ok, true);
assert.deepEqual(refreshNotifyPayload.notified.map((item) => item.commentId), [refreshNotifyCommentPayload.comment.id]);
assert.equal(refreshNotifyPayload.notified[0].codexNotification.status, "queued");
await waitFor(() => codexNotifications.length === 1, "pending Codex notification should run in the background");
assert.equal(codexNotifications[0].comment.id, refreshNotifyCommentPayload.comment.id);
assert.equal(codexNotifications[0].threadId, "");
await waitFor(
  () => getReviewSession(dir, firstSession.id).codex.threadId === "019e-auto-thread",
  "auto Codex thread id should be persisted",
);
assert.equal(getReviewSession(dir, firstSession.id).codex.threadId, "019e-auto-thread");
const immediateRefreshNotifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments/notify-pending?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({ sessionId: firstSession.id }),
  headers: { "content-type": "application/json" },
});
const immediateRefreshNotifyPayload = await immediateRefreshNotifyResponse.json();
assert.equal(immediateRefreshNotifyResponse.ok, true);
assert.deepEqual(immediateRefreshNotifyPayload.notified, []);
assert.equal(codexNotifications.length, 1);
codexNotifications.length = 0;
const createNotifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({
    filePath: "sample.js",
    startLine: 1,
    sessionId: firstSession.id,
    reviewTarget: firstSession.reviewTarget,
    body: "New question should notify Codex.",
    notifyCodex: true,
  }),
  headers: { "content-type": "application/json" },
});
const createNotifyPayload = await createNotifyResponse.json();
assert.equal(createNotifyResponse.ok, true);
assert.equal(createNotifyPayload.codexNotification.ok, true);
assert.equal(createNotifyPayload.codexNotification.status, "queued");
await waitFor(() => codexNotifications.length === 1, "created comment Codex notification should run in the background");
assert.equal(codexNotifications[0].threadId, "019e-auto-thread");
assert.equal(codexNotifications[0].session.id, firstSession.id);
assert.equal(codexNotifications[0].comment.id, createNotifyPayload.comment.id);
assert.equal(codexNotifications[0].replyBaseUrl, `http://127.0.0.1:${address.port}`);
assert.match(buildCodexCommentPrompt(codexNotifications[0]), /HTTP API/);
assert.match(buildCodexCommentPrompt(codexNotifications[0]), /inline-chat CLI or node is unavailable/);
assert.match(
  buildCodexCommentPrompt(codexNotifications[0]),
  new RegExp(`/api/comments/${createNotifyPayload.comment.id}/reply\\?repo=`),
);
await waitFor(
  () => listComments(dir, { sessionId: firstSession.id })
    .find((item) => item.id === createNotifyPayload.comment.id)
    ?.thread.at(-1).codexNotification.status === "sent",
  "created comment Codex notification should be recorded as sent",
);
const notifiedComment = listComments(dir, { sessionId: firstSession.id }).find((item) => item.id === createNotifyPayload.comment.id);
assert.equal(notifiedComment.thread.at(-1).codexNotification.status, "sent");
assert.equal(notifiedComment.pendingCodex.turnId, "turn-test");
const replyNotifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments/${encodeURIComponent(firstSessionComment.id)}/reply?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({ body: "Please ask Codex to handle this.", author: "user", notifyCodex: true }),
  headers: { "content-type": "application/json" },
});
const replyNotifyPayload = await replyNotifyResponse.json();
assert.equal(replyNotifyResponse.ok, true);
assert.equal(replyNotifyPayload.codexNotification.ok, true);
assert.equal(replyNotifyPayload.codexNotification.status, "queued");
await waitFor(() => codexNotifications.length === 2, "reply Codex notification should run in the background");
assert.equal(codexNotifications[1].threadId, "019e-auto-thread");
assert.equal(codexNotifications[1].session.id, firstSession.id);
assert.equal(codexNotifications[1].comment.id, firstSessionComment.id);
const retryNotifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments/${encodeURIComponent(firstSessionComment.id)}/notify?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({}),
  headers: { "content-type": "application/json" },
});
const retryNotifyPayload = await retryNotifyResponse.json();
assert.equal(retryNotifyResponse.ok, true);
assert.equal(retryNotifyPayload.codexNotification.ok, true);
assert.equal(retryNotifyPayload.codexNotification.status, "queued");
await waitFor(() => codexNotifications.length === 3, "retry Codex notification should run in the background");
const deleteSessionResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${encodeURIComponent(secondSession.id)}?repo=${encodeURIComponent(dir)}`, {
  method: "DELETE",
});
const deleteSessionPayload = await deleteSessionResponse.json();
assert.equal(deleteSessionResponse.ok, true);
assert.equal(deleteSessionPayload.deleted, true);
assert.equal(deleteSessionPayload.session.status, "deleted");
const afterDeleteSessionsResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(dir)}`);
const afterDeleteSessionsPayload = await afterDeleteSessionsResponse.json();
assert.equal(afterDeleteSessionsPayload.sessions.some((session) => session.id === secondSession.id), false);
const deletedSessionResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${encodeURIComponent(secondSession.id)}?repo=${encodeURIComponent(dir)}`);
assert.equal(deletedSessionResponse.status, 404);
assert.equal(fs.existsSync(path.dirname(commentsStoragePath(dir, secondSession.id))), false);
assert.deepEqual(listComments(dir, { sessionId: secondSession.id }), []);
const migration = migrateLegacyCommentsToSessions(dir);
assert.equal(migration.migrated, true);
assert.equal(fs.existsSync(migration.markerPath), true);
assert.equal(listReviewSessions(dir).some((session) => session.legacy), true);
const legacySessions = listReviewSessions(dir).filter((session) => session.legacy);
assert.equal(new Set(legacySessions.map((session) => session.reviewTarget.reviewKey)).size, legacySessions.length);
assert.equal(legacySessions.some((session) => session.title.includes("(base ")), true);
assert.deepEqual(listComments(dir, { sessionId: firstSession.id }).map((item) => item.id), [
  firstSessionComment.id,
  refreshNotifyCommentPayload.comment.id,
  createNotifyPayload.comment.id,
]);
const migratedSessionsResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(dir)}`);
const migratedSessionsPayload = await migratedSessionsResponse.json();
assert.equal(migratedSessionsPayload.sessions.some((session) => session.legacy), true);
const secondMigration = migrateLegacyCommentsToSessions(dir);
assert.equal(secondMigration.migrated, false);
assert.equal(secondMigration.repairedSessionCount, 0);

const samplePdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 74 >> stream
BT /F1 24 Tf 72 720 Td (Inline Talk PDF Import) Tj 0 -36 Td /F1 12 Tf (Hello paper markdown.) Tj ET
endstream endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000241 00000 n 
0000000311 00000 n 
trailer << /Root 1 0 R /Size 6 >>
startxref
436
%%EOF
`;
const importedPaper = await importPdfPaper(dir, {
  fileName: "sample.pdf",
  dataBase64: Buffer.from(samplePdf).toString("base64"),
});
assert.equal(importedPaper.pageCount, 1);
assert.equal(readPaperMarkdown(dir, importedPaper.id).includes("Hello paper markdown."), true);
assert.equal(getPaperReviewFiles(dir, normalizeReviewTarget(dir, {
  mode: "paper",
  paperId: importedPaper.id,
  title: importedPaper.title,
}))[0].kind, "paper");
const paperImportResponse = await fetch(`http://127.0.0.1:${address.port}/api/papers/import?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({
    fileName: "api-sample.pdf",
    dataBase64: Buffer.from(samplePdf).toString("base64"),
  }),
  headers: { "content-type": "application/json" },
});
const paperImportPayload = await paperImportResponse.json();
assert.equal(paperImportResponse.ok, true);
assert.equal(paperImportPayload.session.reviewTarget.mode, "paper");
assert.equal(paperImportPayload.paper.markdown.includes("Inline Talk PDF Import"), true);
const imagePaper = await importPdfPaper(dir, {
  fileName: "image.pdf",
  dataBase64: createImagePdf().toString("base64"),
});
const imageMarkdown = readPaperMarkdown(dir, imagePaper.id);
assert.equal(imagePaper.imageCount, 1);
assert.equal(imageMarkdown.includes("![Page 1 image 1](assets/page-1-image-1.png)"), true);
assert.equal(fs.existsSync(path.join(dir, ".git", "inline-chat", "papers", imagePaper.id, "assets", "page-1-image-1.png")), true);
const paperDiffResponse = await fetch(`http://127.0.0.1:${address.port}/api/review-diff?repo=${encodeURIComponent(dir)}&session=${encodeURIComponent(paperImportPayload.session.id)}`);
const paperDiffPayload = await paperDiffResponse.json();
assert.equal(paperDiffResponse.ok, true);
assert.equal(paperDiffPayload.files[0].kind, "paper");
const paperCommentResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({
    filePath: paperDiffPayload.files[0].path,
    startLine: 3,
    selectedText: paperDiffPayload.files[0].hunks[0].lines[2].content,
    sessionId: paperImportPayload.session.id,
    reviewTarget: paperImportPayload.session.reviewTarget,
    body: "Explain this passage.",
    notifyCodex: false,
  }),
  headers: { "content-type": "application/json" },
});
const paperCommentPayload = await paperCommentResponse.json();
assert.equal(paperCommentResponse.ok, true);
assert.equal(paperCommentPayload.comment.reviewTarget.mode, "paper");

await new Promise((resolve) => server.close(resolve));

console.log("smoke ok");

function createImagePdf() {
  const content = Buffer.concat([
    Buffer.from("q 16 0 0 16 72 650 cm\nBI /W 1 /H 1 /CS /RGB /BPC 8 ID\n", "binary"),
    Buffer.from([255, 0, 0]),
    Buffer.from("\nEI\nQ\nBT /F1 18 Tf 72 720 Td (Image PDF) Tj ET\n", "binary"),
  ]);
  const objects = [
    Buffer.from("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n", "binary"),
    Buffer.from("2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n", "binary"),
    Buffer.from("3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n", "binary"),
    Buffer.from("4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n", "binary"),
    Buffer.concat([
      Buffer.from(`5 0 obj << /Length ${content.length} >> stream\n`, "binary"),
      content,
      Buffer.from("endstream endobj\n", "binary"),
    ]),
  ];
  let offset = Buffer.byteLength("%PDF-1.4\n", "binary");
  const offsets = [];
  for (const object of objects) {
    offsets.push(offset);
    offset += object.length;
  }
  const xrefOffset = offset;
  const xref = [
    "xref",
    "0 6",
    "0000000000 65535 f ",
    ...offsets.map((item) => `${String(item).padStart(10, "0")} 00000 n `),
  ].join("\n") + "\n";
  const trailer = `trailer << /Root 1 0 R /Size 6 >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n", "binary"),
    ...objects,
    Buffer.from(xref + trailer, "binary"),
  ]);
}
