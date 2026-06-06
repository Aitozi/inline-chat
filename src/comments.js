import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REVIEW_DIR = "inline-chat";
const EVENTS_FILE = "comments.jsonl";
const LEGACY_REVIEW_DIR = ".inline-review";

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
  const mode = ["working", "base", "commit", "range"].includes(input.mode) ? input.mode : "working";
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
  if (mode === "range") {
    const start = input.start ?? "";
    const end = input.end ?? "HEAD";
    const startCommit = input.startCommit ?? revParse(repoRoot, start) ?? start;
    const endCommit = input.endCommit ?? revParse(repoRoot, end) ?? end;
    return {
      mode,
      start,
      end,
      startCommit,
      endCommit,
      reviewKey: `range:${startCommit ?? "unknown"}..${endCommit ?? "unknown"}`,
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
  if (filterTarget.mode === "range") {
    const matches = commentTarget.startCommit === filterTarget.startCommit
      || commentTarget.start === filterTarget.start;
    const hasStableTarget = Boolean(commentTarget.reviewKey || commentTarget.startCommit || commentTarget.endCommit);
    return {
      matches,
      targetChanged: matches && hasStableTarget,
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

function ensureStorage(repoRoot) {
  const file = storagePath(repoRoot);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  migrateLegacyStorage(repoRoot, file);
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

function appendEvent(repoRoot, event) {
  const file = ensureStorage(repoRoot);
  const fullEvent = {
    ...event,
    eventId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  fs.appendFileSync(file, `${JSON.stringify(fullEvent)}\n`, "utf8");
  return fullEvent;
}

function readEvents(repoRoot) {
  ensureStorage(repoRoot);
  const file = storagePath(repoRoot);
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
  for (const event of readEvents(repoRoot)) {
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
    } else if (event.type === "status_changed") {
      comment.status = event.status;
      comment.updatedAt = event.createdAt;
    }
  }

  return [...comments.values()]
    .filter((comment) => !filters.status || comment.status === filters.status)
    .filter((comment) => !filters.filePath || comment.filePath === filters.filePath)
    .map((comment) => {
      const match = reviewTargetMatch(comment.reviewTarget, filters.reviewTarget);
      return match.matches ? { ...comment, targetChanged: match.targetChanged } : null;
    })
    .filter(Boolean)
    .sort((a, b) => {
      const fileCompare = a.filePath.localeCompare(b.filePath);
      if (fileCompare !== 0) return fileCompare;
      return a.startLine - b.startLine;
    });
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
  appendEvent(repoRoot, { type: "comment_created", comment });
  return comment;
}

export function normalizeCommentIntent(intent) {
  return intent === "task" ? "task" : "question";
}

export function addReply(repoRoot, commentId, input) {
  getComment(repoRoot, commentId);
  appendEvent(repoRoot, {
    type: "reply_added",
    commentId,
    message: {
      id: crypto.randomUUID(),
      author: input.author ?? "codex",
      body: input.body,
      createdAt: new Date().toISOString(),
    },
  });
  return getComment(repoRoot, commentId);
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
  });
  return getComment(repoRoot, commentId);
}

export function changeStatus(repoRoot, commentId, status) {
  getComment(repoRoot, commentId);
  appendEvent(repoRoot, {
    type: "status_changed",
    commentId,
    status,
  });
  return getComment(repoRoot, commentId);
}

export function deleteComment(repoRoot, commentId) {
  const comment = getComment(repoRoot, commentId);
  appendEvent(repoRoot, {
    type: "comment_deleted",
    commentId,
  });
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
