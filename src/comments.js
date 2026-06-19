import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REVIEW_DIR = "inline-chat";
const EVENTS_FILE = "comments.jsonl";
const LEGACY_REVIEW_DIR = ".inline-review";
const SESSION_COMMENTS_DIR = "sessions";

export function resolveRepoRoot(input = ".") {
  const cwd = path.resolve(input);
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return cwd;
  }
}

export function getBaseCommit(repoRoot) {
  return revParse(repoRoot, "HEAD");
}

function revParse(repoRoot, ref) {
  try {
    return execFileSync("git", ["rev-parse", ref], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function mergeBase(repoRoot, base, head = "HEAD") {
  try {
    return execFileSync("git", ["merge-base", base, head], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function getCurrentBranch(repoRoot) {
  try {
    return execFileSync("git", ["branch", "--show-current"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || "HEAD";
  } catch {
    return "HEAD";
  }
}

export function normalizeReviewTarget(repoRoot, input = {}) {
  const mode = ["working", "base", "commit", "paper"].includes(input.mode) ? input.mode : "working";
  if (mode === "paper") {
    const paperId = input.paperId ?? input.documentId ?? "";
    return {
      mode,
      paperId,
      documentId: paperId,
      title: input.title ?? "",
      reviewKey: `paper:${paperId}`,
    };
  }
  if (mode === "commit") {
    const commit = input.commit ?? "";
    const commitSha = input.commitSha ?? revParse(repoRoot, commit) ?? commit;
    return {
      mode,
      commit,
      commitSha,
      reviewKey: `commit:${commitSha}`,
    };
  }
  if (mode === "base") {
    const base = input.base ?? "";
    const baseCommit = input.baseCommit ?? mergeBase(repoRoot, base) ?? revParse(repoRoot, base);
    const headCommit = input.headCommit ?? getBaseCommit(repoRoot);
    return {
      mode,
      base,
      baseCommit,
      headCommit,
      reviewKey: `base:${base}:${baseCommit ?? "unknown"}..${headCommit ?? "working"}`,
    };
  }
  const branch = input.branch ?? getCurrentBranch(repoRoot);
  const headCommit = input.headCommit ?? getBaseCommit(repoRoot);
  return {
    mode: "working",
    branch,
    headCommit,
    reviewKey: `working:${branch}:${headCommit ?? "unborn"}`,
  };
}

function reviewTargetMatch(commentTarget, filterTarget) {
  if (!filterTarget) return { matches: true, targetChanged: false };
  if (!commentTarget) return { matches: true, targetChanged: false };
  if (commentTarget.reviewKey && commentTarget.reviewKey === filterTarget.reviewKey) {
    return { matches: true, targetChanged: false };
  }
  if (commentTarget.mode !== filterTarget.mode) {
    return { matches: false, targetChanged: false };
  }
  if (filterTarget.mode === "paper") {
    return {
      matches: commentTarget.paperId === filterTarget.paperId || commentTarget.documentId === filterTarget.paperId,
      targetChanged: false,
    };
  }
  if (filterTarget.mode === "base") {
    const matches = commentTarget.base === filterTarget.base;
    const hasStableTarget = Boolean(commentTarget.reviewKey || commentTarget.baseCommit || commentTarget.headCommit);
    return {
      matches,
      targetChanged: matches && hasStableTarget,
    };
  }
  if (filterTarget.mode === "commit") {
    return {
      matches: commentTarget.commitSha === filterTarget.commitSha || commentTarget.commit === filterTarget.commit,
      targetChanged: false,
    };
  }
  if (!commentTarget.branch || !filterTarget.branch || commentTarget.branch === filterTarget.branch) {
    return { matches: true, targetChanged: Boolean(commentTarget.reviewKey) };
  }
  return { matches: false, targetChanged: false };
}

export function resolveGitDir(repoRoot) {
  try {
    const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return path.isAbsolute(gitDir) ? gitDir : path.resolve(repoRoot, gitDir);
  } catch {
    return path.join(repoRoot, ".git");
  }
}

export function storagePath(repoRoot) {
  return path.join(resolveGitDir(repoRoot), REVIEW_DIR, EVENTS_FILE);
}

export function commentsStoragePath(repoRoot, sessionId) {
  if (!sessionId) return storagePath(repoRoot);
  return path.join(resolveGitDir(repoRoot), REVIEW_DIR, SESSION_COMMENTS_DIR, encodeURIComponent(sessionId), EVENTS_FILE);
}

export function migrationMarkerPath(repoRoot) {
  return path.join(resolveGitDir(repoRoot), REVIEW_DIR, `${EVENTS_FILE}.migrated`);
}

function ensureStorage(repoRoot, sessionId) {
  const file = commentsStoragePath(repoRoot, sessionId);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  if (!sessionId) migrateLegacyStorage(repoRoot, file);
  if (!fs.existsSync(file)) fs.writeFileSync(file, "", "utf8");
  return file;
}

function legacyStoragePath(repoRoot) {
  return path.join(repoRoot, LEGACY_REVIEW_DIR, EVENTS_FILE);
}

function migrateLegacyStorage(repoRoot, file) {
  if (fs.existsSync(file)) return;
  const legacyFile = legacyStoragePath(repoRoot);
  if (!fs.existsSync(legacyFile)) return;
  fs.copyFileSync(legacyFile, file);
}

function appendEvent(repoRoot, event, sessionId) {
  const file = ensureStorage(repoRoot, sessionId);
  const fullEvent = {
    ...event,
    eventId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  fs.appendFileSync(file, `${JSON.stringify(fullEvent)}\n`, "utf8");
  return fullEvent;
}

function readEvents(repoRoot, filters = {}) {
  if (filters.sessionId) {
    return readEventsFile(commentsStoragePath(repoRoot, filters.sessionId), { optional: true });
  }
  const files = listSessionCommentFiles(repoRoot);
  const events = files.flatMap((file) => readEventsFile(file, { optional: true }));
  return events.concat(readLegacyEvents(repoRoot));
}

function listSessionCommentFiles(repoRoot) {
  const sessionsDir = path.join(resolveGitDir(repoRoot), REVIEW_DIR, SESSION_COMMENTS_DIR);
  if (!fs.existsSync(sessionsDir)) return [];
  return fs.readdirSync(sessionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(sessionsDir, entry.name, EVENTS_FILE))
    .filter((file) => fs.existsSync(file));
}

function readLegacyEvents(repoRoot) {
  ensureStorage(repoRoot, null);
  const events = readEventsFile(storagePath(repoRoot));
  const marker = readMigrationMarker(repoRoot);
  if (!marker?.migratedAt) return events;
  return events.filter((event) => !event.createdAt || event.createdAt > marker.migratedAt);
}

function readMigrationMarker(repoRoot) {
  const file = migrationMarkerPath(repoRoot);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function readLegacyCommentEvents(repoRoot) {
  ensureStorage(repoRoot, null);
  return readEventsFile(storagePath(repoRoot));
}

export function writeCommentEvents(repoRoot, sessionId, events) {
  const file = ensureStorage(repoRoot, sessionId);
  fs.appendFileSync(file, events.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf8");
  return file;
}

export function readCommentEvents(repoRoot, sessionId) {
  return readEventsFile(commentsStoragePath(repoRoot, sessionId), { optional: true });
}

export function replaceCommentEvents(repoRoot, sessionId, events) {
  const file = ensureStorage(repoRoot, sessionId);
  fs.writeFileSync(file, events.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf8");
  return file;
}

export function deleteCommentEventsStorage(repoRoot, sessionId) {
  if (!sessionId) throw new Error("Cannot delete legacy comment storage without a session id.");
  fs.rmSync(path.dirname(commentsStoragePath(repoRoot, sessionId)), { recursive: true, force: true });
}

function readEventsFile(file, options = {}) {
  if (options.optional && !fs.existsSync(file)) return [];
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid JSONL event at ${file}:${index + 1}: ${error.message}`);
      }
    });
}

export function listComments(repoRoot, filters = {}) {
  const comments = new Map();
  for (const event of readEvents(repoRoot, filters)) {
    if (event.type === "comment_created") {
      const comment = structuredClone(event.comment);
      comment.intent = normalizeCommentIntent(comment.intent);
      comments.set(event.comment.id, comment);
      continue;
    }
    if (event.type === "comment_deleted") {
      comments.delete(event.commentId);
      continue;
    }
    const comment = comments.get(event.commentId);
    if (!comment) continue;
    if (event.type === "reply_added") {
      comment.thread.push(event.message);
    } else if (event.type === "message_updated") {
      const message = comment.thread.find((item) => item.id === event.messageId);
      if (message) {
        message.body = event.body;
        message.updatedAt = event.createdAt;
      }
      comment.updatedAt = event.createdAt;
    } else if (event.type === "codex_notification") {
      const message = comment.thread.find((item) => item.id === event.messageId);
      if (message) {
        message.codexNotification = {
          ...event.notification,
          createdAt: event.createdAt,
        };
      }
      comment.updatedAt = event.createdAt;
    } else if (event.type === "status_changed") {
      comment.status = event.status;
      comment.updatedAt = event.createdAt;
    }
  }

  return [...comments.values()]
    .filter((comment) => !filters.status || comment.status === filters.status)
    .filter((comment) => !filters.filePath || comment.filePath === filters.filePath)
    .filter((comment) => !filters.sessionId || comment.sessionId === filters.sessionId)
    .map((comment) => {
      const match = reviewTargetMatch(comment.reviewTarget, filters.reviewTarget);
      if (!match.matches) return null;
      return {
        ...comment,
        targetChanged: match.targetChanged,
        pendingCodex: latestPendingCodexNotification(comment),
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const fileCompare = a.filePath.localeCompare(b.filePath);
      if (fileCompare !== 0) return fileCompare;
      return a.startLine - b.startLine;
    });
}

function latestPendingCodexNotification(comment) {
  const latest = comment.thread.at(-1);
  if (!latest || latest.author !== "user" || !latest.codexNotification) return null;
  return latest.codexNotification.status === "queued" || latest.codexNotification.status === "sent"
    ? latest.codexNotification
    : null;
}

export function getComment(repoRoot, id) {
  const comment = listComments(repoRoot).find((item) => item.id === id);
  if (!comment) throw new Error(`Comment not found: ${id}`);
  return comment;
}

export function createComment(repoRoot, input) {
  const now = new Date().toISOString();
  const comment = {
    id: crypto.randomUUID(),
    repoRoot,
    filePath: normalizeRepoPath(input.filePath),
    baseCommit: input.baseCommit ?? getBaseCommit(repoRoot),
    side: input.side ?? "working",
    startLine: Number(input.startLine),
    endLine: Number(input.endLine ?? input.startLine),
    selectedText: input.selectedText ?? "",
    contextBefore: input.contextBefore ?? [],
    contextAfter: input.contextAfter ?? [],
    sessionId: input.sessionId ?? null,
    reviewTarget: normalizeReviewTarget(repoRoot, input.reviewTarget ?? { mode: "working" }),
    intent: normalizeCommentIntent(input.intent),
    status: "open",
    createdAt: now,
    updatedAt: now,
    thread: [
      {
        id: crypto.randomUUID(),
        author: input.author ?? "user",
        body: input.body,
        createdAt: now,
      },
    ],
  };
  appendEvent(repoRoot, { type: "comment_created", comment }, comment.sessionId);
  return comment;
}

export function normalizeCommentIntent(intent) {
  return intent === "task" ? "task" : "question";
}

export function addReply(repoRoot, commentId, input) {
  const comment = getComment(repoRoot, commentId);
  appendEvent(repoRoot, {
    type: "reply_added",
    commentId,
    message: {
      id: crypto.randomUUID(),
      author: input.author ?? "codex",
      body: input.body,
      createdAt: new Date().toISOString(),
    },
  }, comment.sessionId);
  return getComment(repoRoot, commentId);
}

export function recordCodexNotification(repoRoot, commentId, input = {}) {
  const comment = getComment(repoRoot, commentId);
  const messageId = input.messageId ?? comment.thread.at(-1)?.id;
  if (!messageId) throw new Error(`Comment has no messages: ${commentId}`);
  if (!comment.thread.some((message) => message.id === messageId)) {
    throw new Error(`Message not found in comment ${commentId}: ${messageId}`);
  }
  const status = normalizeCodexNotificationStatus(input);
  appendEvent(repoRoot, {
    type: "codex_notification",
    commentId,
    messageId,
    notification: {
      status,
      ok: Boolean(input.ok),
      skipped: Boolean(input.skipped),
      threadId: input.threadId ?? null,
      turnId: input.turnId ?? null,
      error: input.error ?? null,
    },
  }, comment.sessionId);
  return getComment(repoRoot, commentId);
}

function normalizeCodexNotificationStatus(input) {
  if (input.status === "queued") return "queued";
  if (input.status === "sent") return "sent";
  if (input.status === "skipped") return "skipped";
  if (input.status === "failed") return "failed";
  if (input.ok) return "sent";
  if (input.skipped) return "skipped";
  return "failed";
}

export function updateMessage(repoRoot, commentId, input) {
  const comment = getComment(repoRoot, commentId);
  const messageId = input.messageId ?? comment.thread.at(-1)?.id;
  if (!messageId) throw new Error(`Comment has no messages: ${commentId}`);
  if (!comment.thread.some((message) => message.id === messageId)) {
    throw new Error(`Message not found in comment ${commentId}: ${messageId}`);
  }
  appendEvent(repoRoot, {
    type: "message_updated",
    commentId,
    messageId,
    body: input.body,
  }, comment.sessionId);
  return getComment(repoRoot, commentId);
}

export function changeStatus(repoRoot, commentId, status) {
  const comment = getComment(repoRoot, commentId);
  appendEvent(repoRoot, {
    type: "status_changed",
    commentId,
    status,
  }, comment.sessionId);
  return getComment(repoRoot, commentId);
}

export function deleteComment(repoRoot, commentId) {
  const comment = getComment(repoRoot, commentId);
  appendEvent(repoRoot, {
    type: "comment_deleted",
    commentId,
  }, comment.sessionId);
  return comment;
}

export function normalizeRepoPath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\/+/, "");
}

export function resolveRepoFile(repoRoot, filePath) {
  const normalized = normalizeRepoPath(filePath);
  const resolved = path.resolve(repoRoot, normalized);
  const rootWithSeparator = repoRoot.endsWith(path.sep) ? repoRoot : `${repoRoot}${path.sep}`;
  if (resolved !== repoRoot && !resolved.startsWith(rootWithSeparator)) {
    throw new Error(`Path escapes repository root: ${filePath}`);
  }
  return resolved;
}
