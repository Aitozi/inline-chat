import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addReply,
  changeStatus,
  createComment,
  deleteComment,
  getComment,
  listComments,
  normalizeReviewTarget,
  recordCodexNotification,
  resolveRepoRoot,
  updateMessage,
} from "../src/comments.js";
import { getCommitSummary, getDiff, getRepoInfo, getReviewDiff, getReviewRefs, getStatus, listRepoFiles, readTextFile, searchBranches } from "../src/git.js";
import {
  createReviewSession,
  deleteReviewSession,
  getReviewSession,
  listReviewSessions,
  migrateLegacyCommentsToSessions,
  updateReviewSession,
} from "../src/sessions.js";
import {
  getPaper,
  getPaperReviewFiles,
  importPdfPaper,
  paperAssetPath,
  paperFromMarkdownPath,
  readPaperMarkdown,
} from "../src/papers.js";
import {
  createCodexNotifier,
  normalizeCodexThreadId,
} from "../src/codex-notifier.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");
const PDFJS_BUILD_DIR = path.resolve(__dirname, "../node_modules/pdfjs-dist/build");
const defaultCodexNotifier = createCodexNotifier();
const CODEX_RENOTIFY_AFTER_MS = 5 * 60 * 1000;
const CODEX_REPLY_WAIT_TIMEOUT_MS = 30 * 60 * 1000;
const CODEX_REPLY_WAIT_INTERVAL_MS = 2000;

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
};

export async function startServer({
  repoRoot,
  port,
  codexNotifier = defaultCodexNotifier,
  baseUrl,
  codexReplyWaitTimeoutMs = CODEX_REPLY_WAIT_TIMEOUT_MS,
  codexReplyWaitIntervalMs = CODEX_REPLY_WAIT_INTERVAL_MS,
}) {
  const defaultRepoRoot = resolveRepoRoot(repoRoot ?? ".");
  let replyBaseUrl = baseUrl;
  const server = http.createServer(async (request, response) => {
    try {
      await routeRequest({
        request,
        response,
        defaultRepoRoot,
        codexNotifier,
        replyBaseUrl,
        codexReplyWaitTimeoutMs,
        codexReplyWaitIntervalMs,
      });
    } catch (error) {
      sendJson(response, error.statusCode ?? 500, { error: error.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  if (!replyBaseUrl) {
    const address = server.address();
    const actualPort = typeof address === "object" ? address.port : port;
    replyBaseUrl = `http://127.0.0.1:${actualPort}`;
  }
  server.on("close", () => codexNotifier.shutdown?.());
  return server;
}

async function routeRequest({
  request,
  response,
  defaultRepoRoot,
  codexNotifier,
  replyBaseUrl,
  codexReplyWaitTimeoutMs,
  codexReplyWaitIntervalMs,
}) {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) {
    const repoRoot = resolveRequestRepoRoot(url, defaultRepoRoot);
    await routeApi({
      request,
      response,
      repoRoot,
      url,
      codexNotifier,
      replyBaseUrl,
      codexReplyWaitTimeoutMs,
      codexReplyWaitIntervalMs,
    });
    return;
  }
  serveStatic(response, url.pathname);
}

function resolveRequestRepoRoot(url, defaultRepoRoot) {
  const repo = url.searchParams.get("repo");
  return repo ? resolveRepoRoot(repo) : defaultRepoRoot;
}

async function routeApi({
  request,
  response,
  repoRoot,
  url,
  codexNotifier,
  replyBaseUrl,
  codexReplyWaitTimeoutMs,
  codexReplyWaitIntervalMs,
}) {
  if (request.method === "GET" && url.pathname === "/api/resolve-repo") {
    const input = url.searchParams.get("repo");
    if (!input) return sendJson(response, 400, { error: "Missing repo path." });
    sendJson(response, 200, { repoRoot: resolveExistingRepoRoot(input) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/repo") {
    sendJson(response, 200, {
      app: "inline-chat",
      ...getRepoInfo(repoRoot),
      status: getStatus(repoRoot),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/papers/import") {
    const body = await readBody(request, { maxBytes: 80 * 1024 * 1024 });
    const paper = await importPdfPaper(repoRoot, body);
    const threadId = normalizeCodexThreadId(body.codex?.threadId ?? body.threadId);
    let session = createReviewSession(repoRoot, {
      title: paper.title,
      reviewTarget: {
        mode: "paper",
        paperId: paper.id,
        title: paper.title,
      },
      summary: {
        fileName: paper.fileName,
        pageCount: paper.pageCount,
        imageCount: paper.imageCount,
      },
    });
    if (threadId) {
      session = updateReviewSession(repoRoot, session.id, {
        codex: {
          threadId,
          source: body.codex?.source ?? body.source ?? "url",
          attachedAt: new Date().toISOString(),
        },
      });
    }
    sendJson(response, 201, { paper, session: enrichSession(repoRoot, session) });
    return;
  }

  const paperAssetMatch = url.pathname.match(/^\/api\/papers\/([^/]+)\/assets\/(.+)$/);
  if (request.method === "GET" && paperAssetMatch) {
    const fullPath = paperAssetPath(
      repoRoot,
      decodeURIComponent(paperAssetMatch[1]),
      decodeURIComponent(paperAssetMatch[2]),
    );
    serveFile(response, fullPath);
    return;
  }

  const paperMatch = url.pathname.match(/^\/api\/papers\/([^/]+)$/);
  if (request.method === "GET" && paperMatch) {
    const paper = getPaper(repoRoot, decodeURIComponent(paperMatch[1]));
    sendJson(response, 200, { paper, markdown: readPaperMarkdown(repoRoot, paper.id) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/sessions") {
    sendJson(response, 200, {
      sessions: listReviewSessions(repoRoot).map((session) => enrichSession(repoRoot, session)),
    });
    return;
  }

  const sessionMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (request.method === "GET" && sessionMatch) {
    const session = getReviewSession(repoRoot, decodeURIComponent(sessionMatch[1]));
    sendJson(response, 200, { session: enrichSession(repoRoot, session) });
    return;
  }

  if (request.method === "DELETE" && sessionMatch) {
    const session = deleteReviewSession(repoRoot, decodeURIComponent(sessionMatch[1]));
    sendJson(response, 200, { deleted: true, session: enrichSession(repoRoot, session) });
    return;
  }

  const sessionCodexMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/codex$/);
  if ((request.method === "PATCH" || request.method === "POST") && sessionCodexMatch) {
    const body = await readBody(request);
    const threadId = normalizeCodexThreadId(body.threadId);
    const sessionId = decodeURIComponent(sessionCodexMatch[1]);
    const existing = getReviewSession(repoRoot, sessionId);
    const session = updateReviewSession(repoRoot, sessionId, {
      codex: threadId
        ? {
          ...(existing.codex ?? {}),
          threadId,
          source: body.source ?? "manual",
          attachedAt: new Date().toISOString(),
        }
        : null,
    });
    sendJson(response, 200, { session: enrichSession(repoRoot, session) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/sessions") {
    const body = await readBody(request);
    assertRequestedReviewMode(body.reviewTarget ?? body);
    const threadId = normalizeCodexThreadId(body.codex?.threadId ?? body.threadId);
    let session = createReviewSession(repoRoot, body);
    if (threadId) {
      session = updateReviewSession(repoRoot, session.id, {
        codex: {
          threadId,
          source: body.codex?.source ?? body.source ?? "url",
          attachedAt: new Date().toISOString(),
        },
      });
    }
    sendJson(response, 201, { session: enrichSession(repoRoot, session) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/files") {
    const review = readReviewTarget(repoRoot, url);
    if (review.mode === "paper") {
      sendJson(response, 200, { files: getPaperReviewFiles(repoRoot, review).map((file) => file.path) });
      return;
    }
    sendJson(response, 200, { files: listRepoFiles(repoRoot, review) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/file") {
    const filePath = url.searchParams.get("path");
    if (!filePath) return sendJson(response, 400, { error: "Missing path." });
    const review = readReviewTarget(repoRoot, url);
    if (review.mode === "paper") {
      const paperId = paperFromMarkdownPath(filePath);
      if (!paperId || paperId !== review.paperId) {
        return sendJson(response, 404, { error: `File not found: ${filePath}` });
      }
      sendJson(response, 200, { filePath, content: readPaperMarkdown(repoRoot, paperId), review });
      return;
    }
    const content = readTextFile(repoRoot, filePath, review);
    sendJson(response, 200, { filePath, content, review });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/review-refs") {
    sendJson(response, 200, getReviewRefs(repoRoot));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/branches/search") {
    const query = url.searchParams.get("q") ?? "";
    sendJson(response, 200, { branches: searchBranches(repoRoot, query) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/review-diff") {
    const review = readReviewTarget(repoRoot, url);
    const normalizedReview = normalizeReviewTarget(repoRoot, review);
    if (normalizedReview.mode === "paper") {
      sendJson(response, 200, {
        files: getPaperReviewFiles(repoRoot, normalizedReview),
        review: normalizedReview,
        commits: { current: null, base: null },
      });
      return;
    }
    sendJson(response, 200, {
      files: enrichReviewDiffFiles(repoRoot, getReviewDiff(repoRoot, review), normalizedReview),
      review: normalizedReview,
      commits: summarizeReviewCommits(repoRoot, normalizedReview),
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/diff") {
    sendJson(response, 200, { diff: getDiff(repoRoot) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/comments") {
    const status = url.searchParams.get("status") ?? undefined;
    const filePath = url.searchParams.get("file") ?? undefined;
    const sessionId = url.searchParams.get("session") ?? undefined;
    const review = normalizeReviewTarget(repoRoot, readReviewTarget(repoRoot, url));
    const reviewTarget = url.searchParams.get("scope") === "all" ? undefined : review;
    sendJson(response, 200, { comments: listComments(repoRoot, { status, filePath, sessionId, reviewTarget }), review });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/comments/migrate") {
    sendJson(response, 200, migrateLegacyCommentsToSessions(repoRoot));
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/comments/")) {
    const id = decodeURIComponent(url.pathname.split("/").at(-1));
    sendJson(response, 200, { comment: getComment(repoRoot, id) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/comments") {
    const body = await readBody(request);
    if (body.sessionId) getReviewSession(repoRoot, body.sessionId);
    const comment = createComment(repoRoot, { ...body, author: "user" });
    const codexNotification = await notifyAndRecordCodexForReply({
      repoRoot,
      comment,
      notify: body.notifyCodex !== false,
      codexNotifier,
      replyBaseUrl,
      codexReplyWaitTimeoutMs,
      codexReplyWaitIntervalMs,
    });
    sendJson(response, 201, { comment: getComment(repoRoot, comment.id), codexNotification });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/comments/notify-pending") {
    const body = await readBody(request);
    const sessionId = body.sessionId ?? url.searchParams.get("session");
    if (!sessionId) return sendJson(response, 400, { error: "Missing session id." });
    getReviewSession(repoRoot, sessionId);
    const comments = listComments(repoRoot, { status: "open", sessionId });
    const pending = comments.filter((comment) => shouldNotifyPendingCodexComment(comment));
    const results = [];
    for (const comment of pending) {
      results.push({
        commentId: comment.id,
        codexNotification: await notifyAndRecordCodexForReply({
          repoRoot,
          comment,
          notify: true,
          codexNotifier,
          replyBaseUrl,
          codexReplyWaitTimeoutMs,
          codexReplyWaitIntervalMs,
        }),
      });
    }
    sendJson(response, 200, { notified: results });
    return;
  }

  const replyMatch = url.pathname.match(/^\/api\/comments\/([^/]+)\/reply$/);
  if (request.method === "POST" && replyMatch) {
    const body = await readBody(request);
    const comment = addReply(repoRoot, decodeURIComponent(replyMatch[1]), {
      body: body.body,
      author: body.author ?? "codex",
    });
    const codexNotification = await notifyAndRecordCodexForReply({
      repoRoot,
      comment,
      notify: body.notifyCodex !== false,
      codexNotifier,
      replyBaseUrl,
      codexReplyWaitTimeoutMs,
      codexReplyWaitIntervalMs,
    });
    sendJson(response, 200, { comment: getComment(repoRoot, comment.id), codexNotification });
    return;
  }

  const notifyMatch = url.pathname.match(/^\/api\/comments\/([^/]+)\/notify$/);
  if (request.method === "POST" && notifyMatch) {
    const comment = getComment(repoRoot, decodeURIComponent(notifyMatch[1]));
    const codexNotification = await notifyAndRecordCodexForReply({
      repoRoot,
      comment,
      notify: true,
      codexNotifier,
      replyBaseUrl,
      codexReplyWaitTimeoutMs,
      codexReplyWaitIntervalMs,
    });
    sendJson(response, 200, { comment: getComment(repoRoot, comment.id), codexNotification });
    return;
  }

  const updateMessageMatch = url.pathname.match(/^\/api\/comments\/([^/]+)\/messages\/([^/]+)$/);
  if ((request.method === "PATCH" || request.method === "POST") && updateMessageMatch) {
    const body = await readBody(request);
    const comment = updateMessage(repoRoot, decodeURIComponent(updateMessageMatch[1]), {
      messageId: decodeURIComponent(updateMessageMatch[2]),
      body: body.body,
    });
    sendJson(response, 200, { comment });
    return;
  }

  const deleteMatch = url.pathname.match(/^\/api\/comments\/([^/]+)$/);
  if (request.method === "DELETE" && deleteMatch) {
    const comment = deleteComment(repoRoot, decodeURIComponent(deleteMatch[1]));
    sendJson(response, 200, { deleted: true, comment });
    return;
  }

  const resolveMatch = url.pathname.match(/^\/api\/comments\/([^/]+)\/resolve$/);
  if (request.method === "POST" && resolveMatch) {
    const comment = changeStatus(repoRoot, decodeURIComponent(resolveMatch[1]), "resolved");
    sendJson(response, 200, { comment });
    return;
  }

  sendJson(response, 404, { error: "Not found." });
}

function shouldNotifyPendingCodexComment(comment) {
  const latest = comment.thread.at(-1);
  if (!latest || latest.author !== "user") return false;
  const notification = latest.codexNotification;
  if (!notification) return true;
  if (notification.status === "failed" || notification.status === "skipped") return true;
  if (notification.status === "queued") return false;
  if (notification.status !== "sent") return false;
  const sentAt = Date.parse(notification.createdAt ?? "");
  if (!Number.isFinite(sentAt)) return true;
  return Date.now() - sentAt >= CODEX_RENOTIFY_AFTER_MS;
}

async function notifyAndRecordCodexForReply({
  repoRoot,
  comment,
  notify,
  codexNotifier,
  replyBaseUrl,
  codexReplyWaitTimeoutMs,
  codexReplyWaitIntervalMs,
}) {
  const latest = comment.thread.at(-1);
  if (!notify || latest?.author !== "user" || !comment.sessionId) {
    return { ok: false, skipped: true, status: "skipped" };
  }
  const queuedNotification = {
    ok: true,
    queued: true,
    status: "queued",
    threadId: null,
    turnId: null,
    error: null,
  };
  recordCodexNotification(repoRoot, comment.id, {
    ...queuedNotification,
    messageId: latest.id,
  });
  void notifyCodexForReply({
    repoRoot,
    commentId: comment.id,
    messageId: latest.id,
    notify,
    codexNotifier,
    replyBaseUrl,
    codexReplyWaitTimeoutMs,
    codexReplyWaitIntervalMs,
  });
  return queuedNotification;
}

async function notifyCodexForReply({
  repoRoot,
  commentId,
  messageId,
  notify,
  codexNotifier,
  replyBaseUrl,
  codexReplyWaitTimeoutMs,
  codexReplyWaitIntervalMs,
}) {
  let comment;
  try {
    comment = getComment(repoRoot, commentId);
  } catch (error) {
    console.warn(`[inline-chat] Failed to load comment ${commentId} for Codex notification: ${error.message}`);
    return;
  }
  if (!notify || !commentStillNeedsCodexReply(repoRoot, commentId, messageId) || !comment.sessionId) {
    recordCodexNotification(repoRoot, commentId, {
      ok: false,
      skipped: true,
      status: "skipped",
      messageId,
    });
    return;
  }
  const session = getReviewSession(repoRoot, comment.sessionId);
  const threadId = normalizeCodexThreadId(session.codex?.threadId);
  let persistedThreadId = threadId;
  const persistThreadId = async (nextThreadId) => {
    const returnedThreadId = normalizeCodexThreadId(nextThreadId);
    if (!returnedThreadId || returnedThreadId === persistedThreadId) return;
    updateReviewSession(repoRoot, session.id, {
      codex: {
        ...(session.codex ?? {}),
        threadId: returnedThreadId,
        source: threadId ? session.codex?.source ?? "existing" : "auto",
        attachedAt: new Date().toISOString(),
      },
    });
    persistedThreadId = returnedThreadId;
  };
  try {
    const result = await codexNotifier.notifyCommentReply({
      threadId,
      repoRoot,
      session,
      comment,
      replyBaseUrl,
      onThreadStarted: persistThreadId,
      shouldStart: () => commentStillNeedsCodexReply(repoRoot, commentId, messageId),
      waitUntilComplete: () => waitForCodexReply({
        repoRoot,
        commentId,
        messageId,
        timeoutMs: codexReplyWaitTimeoutMs,
        intervalMs: codexReplyWaitIntervalMs,
      }),
    });
    if (result.skipped) {
      recordCodexNotification(repoRoot, commentId, {
        ...result,
        status: "skipped",
        messageId,
      });
      return;
    }
    await persistThreadId(result.threadId);
    recordCodexNotification(repoRoot, commentId, {
      ...result,
      status: "sent",
      messageId,
    });
  } catch (error) {
    console.warn(`[inline-chat] Failed to notify Codex${threadId ? ` thread ${threadId}` : ""}: ${error.message}`);
    recordCodexNotification(repoRoot, commentId, {
      ok: false,
      threadId: threadId || null,
      error: error.message,
      status: "failed",
      messageId,
    });
  }
}

function commentStillNeedsCodexReply(repoRoot, commentId, messageId) {
  let comment;
  try {
    comment = getComment(repoRoot, commentId);
  } catch {
    return false;
  }
  if (comment.status === "resolved") return false;
  const messageIndex = comment.thread.findIndex((message) => message.id === messageId);
  if (messageIndex < 0) return false;
  const message = comment.thread[messageIndex];
  if (message.author !== "user") return false;
  return !comment.thread.slice(messageIndex + 1).some((item) => item.author === "codex");
}

async function waitForCodexReply({ repoRoot, commentId, messageId, timeoutMs, intervalMs }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!commentStillNeedsCodexReply(repoRoot, commentId, messageId)) return;
    await sleep(intervalMs);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readReviewTarget(repoRoot, url) {
  const sessionId = url.searchParams.get("session");
  if (sessionId) {
    return refreshLiveReviewTarget(repoRoot, getReviewSession(repoRoot, sessionId).reviewTarget);
  }
  return readReviewQuery(url);
}

function assertSupportedReviewTarget(reviewTarget) {
  if (reviewTarget.mode === "range") {
    const error = new Error("Commit range reviews are no longer supported.");
    error.statusCode = 400;
    throw error;
  }
  return reviewTarget;
}

function refreshLiveReviewTarget(repoRoot, reviewTarget) {
  const supportedTarget = assertSupportedReviewTarget(reviewTarget);
  if (supportedTarget.mode === "base") {
    return normalizeReviewTarget(repoRoot, {
      ...supportedTarget,
      baseCommit: undefined,
      headCommit: undefined,
    });
  }
  if (supportedTarget.mode === "working") {
    return normalizeReviewTarget(repoRoot, {
      ...supportedTarget,
      branch: undefined,
      headCommit: undefined,
    });
  }
  return normalizeReviewTarget(repoRoot, supportedTarget);
}

function assertRequestedReviewMode(input = {}) {
  if (input.mode && !["working", "base", "commit", "paper"].includes(input.mode)) {
    const error = new Error(`Unsupported review mode: ${input.mode}`);
    error.statusCode = 400;
    throw error;
  }
}

function enrichSession(repoRoot, session) {
  const reviewTarget = refreshLiveReviewTarget(repoRoot, session.reviewTarget);
  const comments = listComments(repoRoot, { sessionId: session.id });
  const baseCommitSummary = reviewTarget.mode === "base"
    ? getCommitSummary(repoRoot, reviewTarget.baseCommit)
    : null;
  return {
    ...session,
    reviewTarget,
    reviewSummaryTitle: summarizeReviewTargetTitle(repoRoot, reviewTarget),
    baseCommitSummary,
    comments: {
      total: comments.length,
      open: comments.filter((comment) => comment.status === "open").length,
      resolved: comments.filter((comment) => comment.status === "resolved").length,
    },
  };
}

function enrichReviewDiffFiles(repoRoot, files, reviewTarget) {
  return files.map((file) => ({
    ...file,
    lineCount: reviewFileLineCount(repoRoot, file.path, reviewTarget),
  }));
}

function reviewFileLineCount(repoRoot, filePath, reviewTarget) {
  try {
    return countTextLines(readTextFile(repoRoot, filePath, reviewTarget));
  } catch {
    return null;
  }
}

function countTextLines(content) {
  if (!content) return 0;
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

function summarizeReviewTargetTitle(repoRoot, reviewTarget) {
  if (reviewTarget.mode === "paper") return reviewTarget.title || "Paper reading";
  try {
    const diff = getReviewDiff(repoRoot, reviewTarget);
    return summarizeDiffTitle(diff);
  } catch {
    return fallbackReviewTargetTitle(reviewTarget);
  }
}

function summarizeDiffTitle(files) {
  if (!files.length) return "No diff changes";
  const totals = files.reduce((total, file) => ({
    additions: total.additions + (file.additions ?? 0),
    deletions: total.deletions + (file.deletions ?? 0),
  }), { additions: 0, deletions: 0 });
  const stats = `(+${totals.additions}/-${totals.deletions})`;
  const logicalScope = summarizeLogicalDiffScope(files);
  if (logicalScope) return `Update ${logicalScope} logic ${stats}`;

  const directory = commonDirectory(files.map((file) => file.path));
  if (directory) return `Update ${humanizePathScope(directory)} logic ${stats}`;

  const pathScope = summarizePathScope(files);
  if (pathScope) return `Update ${pathScope} logic ${stats}`;

  return `Update review scope ${stats}`;
}

function commonDirectory(paths) {
  const directories = paths
    .map((item) => item.split("/").slice(0, -1))
    .filter((parts) => parts.length > 0);
  if (!directories.length) return "";
  const [first, ...rest] = directories;
  const common = [];
  for (const [index, part] of first.entries()) {
    if (!rest.every((directory) => directory[index] === part)) break;
    common.push(part);
  }
  return common.join("/");
}

function summarizeLogicalDiffScope(files) {
  const candidates = new Map();
  let order = 0;
  for (const file of files) {
    for (const hunk of file.hunks ?? []) {
      for (const line of hunk.lines ?? []) {
        if (line.type !== "add" && line.type !== "delete") continue;
        for (const tokens of tokenSequences(line.content)) {
          for (const candidate of phraseCandidates(tokens)) {
            const key = candidate.join(" ");
            const current = candidates.get(key) ?? {
              tokens: candidate,
              score: 0,
              order: order++,
            };
            current.score += phraseScore(candidate);
            candidates.set(key, current);
          }
        }
      }
    }
  }
  const selected = [...candidates.values()]
    .filter((candidate) => isUsefulScope(candidate.tokens))
    .sort(compareScopeCandidates)[0];
  return selected ? humanizeScopeWords(selected.tokens) : "";
}

function tokenSequences(content) {
  return [...content.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,}/g)]
    .map((match) => splitIdentifierWords(match[0]))
    .filter((tokens) => tokens.length > 0);
}

function splitIdentifierWords(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+|_/)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 2 && !TITLE_STOP_WORDS.has(word));
}

function phraseCandidates(tokens) {
  const candidates = [];
  const maxLength = Math.min(4, tokens.length);
  for (let length = maxLength; length >= 1; length -= 1) {
    for (let index = 0; index <= tokens.length - length; index += 1) {
      candidates.push(tokens.slice(index, index + length));
    }
  }
  return candidates;
}

function phraseScore(tokens) {
  return tokens.length * tokens.length;
}

function isUsefulScope(tokens) {
  if (!tokens.length) return false;
  if (tokens.length === 1) return !WEAK_SCOPE_WORDS.has(tokens[0]);
  return !WEAK_SCOPE_WORDS.has(tokens.at(-1));
}

function compareScopeCandidates(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  if (b.tokens.length !== a.tokens.length) return b.tokens.length - a.tokens.length;
  return a.order - b.order;
}

function summarizePathScope(files) {
  const candidates = new Map();
  let order = 0;
  for (const file of files) {
    const tokens = splitIdentifierWords(file.path.replace(/\.[^.]+$/, ""));
    for (const candidate of phraseCandidates(tokens).filter((item) => item.length <= 3)) {
      const key = candidate.join(" ");
      const current = candidates.get(key) ?? {
        tokens: candidate,
        score: 0,
        order: order++,
      };
      current.score += phraseScore(candidate);
      candidates.set(key, current);
    }
  }
  const selected = [...candidates.values()]
    .filter((candidate) => isUsefulScope(candidate.tokens))
    .sort(compareScopeCandidates)[0];
  return selected ? humanizeScopeWords(selected.tokens) : "";
}

function humanizePathScope(value) {
  return humanizeScopeWords(splitIdentifierWords(value));
}

function humanizeScopeWords(words) {
  const result = [];
  for (let index = 0; index < words.length; index += 1) {
    const pair = `${words[index]} ${words[index + 1] ?? ""}`.trim();
    if (HYPHENATED_TITLE_PAIRS.has(pair)) {
      result.push(pair.replace(" ", "-"));
      index += 1;
      continue;
    }
    result.push(TITLE_WORD_REPLACEMENTS.get(words[index]) ?? words[index]);
  }
  return result.join(" ");
}

const TITLE_STOP_WORDS = new Set([
  "and",
  "are",
  "async",
  "await",
  "bool",
  "class",
  "const",
  "else",
  "enum",
  "export",
  "false",
  "from",
  "function",
  "impl",
  "import",
  "let",
  "match",
  "mod",
  "mut",
  "null",
  "pub",
  "return",
  "self",
  "static",
  "str",
  "string",
  "struct",
  "this",
  "true",
  "type",
  "undefined",
  "usize",
  "void",
]);

const WEAK_SCOPE_WORDS = new Set([
  "enabled",
  "false",
  "legacy",
  "mode",
  "name",
  "new",
  "old",
  "true",
  "value",
]);

const HYPHENATED_TITLE_PAIRS = new Set([
  "case sensitive",
  "column level",
  "row level",
]);

const TITLE_WORD_REPLACEMENTS = new Map([
  ["api", "API"],
  ["cli", "CLI"],
  ["css", "CSS"],
  ["html", "HTML"],
  ["http", "HTTP"],
  ["json", "JSON"],
  ["pdf", "PDF"],
  ["sql", "SQL"],
  ["ui", "UI"],
  ["url", "URL"],
]);

function shortSha(value) {
  return value ? String(value).slice(0, 8) : "unknown";
}

function fallbackReviewTargetTitle(reviewTarget) {
  if (reviewTarget.mode === "base") return `Changes against ${reviewTarget.base || "base"}`;
  if (reviewTarget.mode === "commit") return `Commit ${shortSha(reviewTarget.commitSha || reviewTarget.commit)}`;
  return `Working tree changes`;
}

function summarizeReviewCommits(repoRoot, reviewTarget) {
  if (reviewTarget.mode === "paper") {
    return { current: null, base: null };
  }
  if (reviewTarget.mode === "base") {
    return {
      current: getCommitSummary(repoRoot, reviewTarget.headCommit),
      base: getCommitSummary(repoRoot, reviewTarget.baseCommit),
    };
  }
  if (reviewTarget.mode === "commit") {
    return {
      current: getCommitSummary(repoRoot, reviewTarget.commitSha || reviewTarget.commit),
      base: null,
    };
  }
  return {
    current: getCommitSummary(repoRoot, reviewTarget.headCommit),
    base: null,
  };
}

function resolveExistingRepoRoot(input) {
  const absolute = path.resolve(input);
  if (!fs.existsSync(absolute)) {
    throw new Error(`Path does not exist: ${input}`);
  }
  if (!fs.statSync(absolute).isDirectory()) {
    throw new Error(`Path is not a directory: ${input}`);
  }
  const repoRoot = resolveRepoRoot(absolute);
  try {
    fs.statSync(path.join(repoRoot, ".git"));
  } catch {
    throw new Error(`Path is not inside a git repository: ${input}`);
  }
  return repoRoot;
}

function serveStatic(response, pathname) {
  if (pathname.startsWith("/vendor/pdfjs/")) {
    servePdfJsVendor(response, pathname);
    return;
  }
  const relative = ["/", "/paper", "/paper/"].includes(pathname)
    ? "index.html"
    : pathname.replace(/^\/+/, "");
  const fullPath = path.resolve(PUBLIC_DIR, relative);
  const publicRoot = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : `${PUBLIC_DIR}${path.sep}`;
  if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(publicRoot)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const extension = path.extname(fullPath);
  serveFile(response, fullPath, extension);
}

function servePdfJsVendor(response, pathname) {
  const fileName = pathname.split("/").at(-1);
  if (!["pdf.mjs", "pdf.worker.mjs"].includes(fileName)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const fullPath = path.join(PDFJS_BUILD_DIR, fileName);
  if (!fs.existsSync(fullPath)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  serveFile(response, fullPath, ".mjs");
}

function serveFile(response, fullPath, extension = path.extname(fullPath)) {
  response.writeHead(200, {
    "content-type": MIME_TYPES[extension.toLowerCase()] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  response.end(fs.readFileSync(fullPath));
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

async function readBody(request, options = {}) {
  const chunks = [];
  let total = 0;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error("Request body is too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function readReviewQuery(url) {
  const mode = url.searchParams.get("mode") ?? "working";
  if (!["working", "base", "commit", "paper"].includes(mode)) {
    const error = new Error(`Unsupported review mode: ${mode}`);
    error.statusCode = 400;
    throw error;
  }
  return {
    mode,
    base: url.searchParams.get("base") ?? undefined,
    commit: url.searchParams.get("commit") ?? undefined,
    paperId: url.searchParams.get("paper") ?? url.searchParams.get("paperId") ?? undefined,
  };
}
