import assert from "node:assert/strict";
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
  resolveRepoRoot,
  updateMessage,
} from "../src/comments.js";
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
const appScript = fs.readFileSync(path.resolve("public/app.js"), "utf8");
assert.match(appScript, /label: "Hide unmodified lines"/);
assert.doesNotMatch(appScript, /function renderExpandedFold[\s\S]*label: `\$\{count\} unmodified/);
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
process.env.PATH = `${gitWrapperDir}${path.delimiter}${originalPath}`;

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
assert.equal(comments.length, 3);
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
      return { ok: true, threadId: payload.threadId, turnId: "turn-test" };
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
const rangeDiffResponse = await fetch(`http://127.0.0.1:${address.port}/api/review-diff?mode=range&start=${encodeURIComponent(initialCommit)}&end=HEAD`);
const rangeDiffPayload = await rangeDiffResponse.json();
assert.equal(rangeDiffResponse.status, 400);
assert.equal(rangeDiffPayload.error, "Unsupported review mode: range");
const commentsResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?mode=base&base=${encodeURIComponent(defaultBranch)}`);
const commentsPayload = await commentsResponse.json();
assert.deepEqual(new Set(commentsPayload.comments.map((item) => item.id)), new Set([comment.id, legacyTargetComment.id]));
const allCommentsResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments?mode=base&base=${encodeURIComponent(defaultBranch)}&scope=all`);
const allCommentsPayload = await allCommentsResponse.json();
assert.deepEqual(new Set(allCommentsPayload.comments.map((item) => item.id)), new Set([comment.id, otherTargetComment.id, legacyTargetComment.id]));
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
const sessionsResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions?repo=${encodeURIComponent(dir)}`);
const sessionsPayload = await sessionsResponse.json();
assert.equal(sessionsPayload.sessions.find((session) => session.id === firstSession.id).comments.open, 1);
assert.equal(sessionsPayload.sessions.find((session) => session.id === firstSession.id).baseCommitSummary.subject, "Update sample");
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
const bindCodexResponse = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${encodeURIComponent(firstSession.id)}/codex?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({ threadId: "019e-test-thread", source: "smoke" }),
  headers: { "content-type": "application/json" },
});
const bindCodexPayload = await bindCodexResponse.json();
assert.equal(bindCodexResponse.ok, true);
assert.equal(bindCodexPayload.session.codex.threadId, "019e-test-thread");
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
assert.equal(codexNotifications.length, 1);
assert.equal(codexNotifications[0].threadId, "019e-test-thread");
assert.equal(codexNotifications[0].session.id, firstSession.id);
assert.equal(codexNotifications[0].comment.id, createNotifyPayload.comment.id);
const replyNotifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/comments/${encodeURIComponent(firstSessionComment.id)}/reply?repo=${encodeURIComponent(dir)}`, {
  method: "POST",
  body: JSON.stringify({ body: "Please ask Codex to handle this.", author: "user", notifyCodex: true }),
  headers: { "content-type": "application/json" },
});
const replyNotifyPayload = await replyNotifyResponse.json();
assert.equal(replyNotifyResponse.ok, true);
assert.equal(replyNotifyPayload.codexNotification.ok, true);
assert.equal(codexNotifications.length, 2);
assert.equal(codexNotifications[1].threadId, "019e-test-thread");
assert.equal(codexNotifications[1].session.id, firstSession.id);
assert.equal(codexNotifications[1].comment.id, firstSessionComment.id);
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
assert.deepEqual(listComments(dir, { sessionId: firstSession.id }).map((item) => item.id), [firstSessionComment.id, createNotifyPayload.comment.id]);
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
