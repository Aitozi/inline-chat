import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  deleteCommentEventsStorage,
  migrationMarkerPath,
  normalizeReviewTarget,
  readCommentEvents,
  readLegacyCommentEvents,
  replaceCommentEvents,
  resolveGitDir,
  writeCommentEvents,
} from "./comments.js";

const REVIEW_DIR = "inline-chat";
const SESSIONS_FILE = "sessions.jsonl";

export function sessionsPath(repoRoot) {
  return path.join(resolveGitDir(repoRoot), REVIEW_DIR, SESSIONS_FILE);
}

function ensureSessionStorage(repoRoot) {
  const file = sessionsPath(repoRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, "", "utf8");
  return file;
}

function appendSessionEvent(repoRoot, event) {
  const file = ensureSessionStorage(repoRoot);
  const fullEvent = {
    ...event,
    eventId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  fs.appendFileSync(file, `${JSON.stringify(fullEvent)}\n`, "utf8");
  return fullEvent;
}

function readSessionEvents(repoRoot) {
  ensureSessionStorage(repoRoot);
  const file = sessionsPath(repoRoot);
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

function materializeReviewSessions(repoRoot) {
  const sessions = new Map();
  for (const event of readSessionEvents(repoRoot)) {
    if (event.type === "session_created") {
      sessions.set(event.session.id, structuredClone(event.session));
      continue;
    }
    if (event.type === "session_updated") {
      const session = sessions.get(event.sessionId);
      if (!session) continue;
      sessions.set(event.sessionId, {
        ...session,
        ...event.patch,
        updatedAt: event.createdAt,
      });
    }
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function listReviewSessions(repoRoot) {
  return materializeReviewSessions(repoRoot).filter((session) => !["merged", "deleted"].includes(session.status));
}

export function getReviewSession(repoRoot, sessionId, options = {}) {
  const sessions = options.includeInactive ? materializeReviewSessions(repoRoot) : listReviewSessions(repoRoot);
  const session = sessions.find((item) => item.id === sessionId);
  if (!session) {
    const error = new Error(`Review session not found: ${sessionId}`);
    error.statusCode = 404;
    throw error;
  }
  return session;
}

export function createReviewSession(repoRoot, input = {}) {
  const reviewTarget = normalizeReviewTarget(repoRoot, input.reviewTarget ?? input);
  const now = new Date().toISOString();
  const session = {
    id: input.id ?? crypto.randomUUID(),
    repoRoot,
    reviewTarget,
    title: input.title || formatReviewSessionTitle(reviewTarget),
    status: input.status ?? "open",
    summary: input.summary ?? null,
    legacy: Boolean(input.legacy),
    createdAt: now,
    updatedAt: now,
  };
  appendSessionEvent(repoRoot, { type: "session_created", session });
  return session;
}

export function updateReviewSession(repoRoot, sessionId, patch) {
  getReviewSession(repoRoot, sessionId, { includeInactive: true });
  appendSessionEvent(repoRoot, {
    type: "session_updated",
    sessionId,
    patch,
  });
  return getReviewSession(repoRoot, sessionId, { includeInactive: true });
}

export function deleteReviewSession(repoRoot, sessionId) {
  const session = updateReviewSession(repoRoot, sessionId, {
    status: "deleted",
    deletedAt: new Date().toISOString(),
  });
  deleteCommentEventsStorage(repoRoot, sessionId);
  return session;
}

export function migrateLegacyCommentsToSessions(repoRoot) {
  const markerFile = migrationMarkerPath(repoRoot);
  if (fs.existsSync(markerFile)) {
    const repair = repairLegacySessionDuplicates(repoRoot);
    return {
      migrated: false,
      reason: "Legacy comments have already been migrated.",
      markerPath: markerFile,
      ...repair,
    };
  }

  const legacyEvents = readLegacyCommentEvents(repoRoot);
  const existingSessions = new Map(listReviewSessions(repoRoot).map((session) => [session.id, session]));
  const commentSessionIds = new Map();
  const batches = new Map();
  const createdSessions = [];

  for (const event of legacyEvents) {
    let sessionId = null;
    let migratedEvent = structuredClone(event);
    if (event.type === "comment_created") {
      const comment = event.comment;
      sessionId = comment.sessionId || legacySessionId(repoRoot, comment);
      commentSessionIds.set(comment.id, sessionId);
      const session = ensureMigrationSession(repoRoot, existingSessions, comment, sessionId);
      if (!existingSessions.has(session.id)) {
        existingSessions.set(session.id, session);
        createdSessions.push(session);
      }
      migratedEvent.comment = {
        ...comment,
        sessionId,
        reviewTarget: comment.reviewTarget ?? session.reviewTarget,
      };
    } else {
      sessionId = commentSessionIds.get(event.commentId);
    }
    if (!sessionId) continue;
    if (!batches.has(sessionId)) batches.set(sessionId, []);
    batches.get(sessionId).push(migratedEvent);
  }

  for (const [sessionId, events] of batches) {
    writeCommentEvents(repoRoot, sessionId, events);
  }

  const migratedAt = new Date().toISOString();
  fs.writeFileSync(markerFile, JSON.stringify({
    migratedAt,
    source: "comments.jsonl",
    legacyEventCount: legacyEvents.length,
    migratedEventCount: [...batches.values()].reduce((total, events) => total + events.length, 0),
    sessionIds: [...batches.keys()],
  }, null, 2), "utf8");

  const repair = repairLegacySessionDuplicates(repoRoot);

  return {
    migrated: true,
    markerPath: markerFile,
    legacyEventCount: legacyEvents.length,
    migratedEventCount: [...batches.values()].reduce((total, events) => total + events.length, 0),
    sessionCount: batches.size,
    createdSessions,
    ...repair,
  };
}

function ensureMigrationSession(repoRoot, existingSessions, comment, sessionId) {
  const existing = existingSessions.get(sessionId);
  if (existing) return existing;
  const reviewTarget = normalizeReviewTarget(repoRoot, comment.reviewTarget ?? { mode: "working" });
  return createReviewSession(repoRoot, {
    id: sessionId,
    reviewTarget,
    title: formatReviewSessionTitle(reviewTarget, {
      legacy: !comment.sessionId,
      includeBaseCommit: !comment.sessionId,
    }),
    legacy: !comment.sessionId,
  });
}

function legacySessionId(repoRoot, comment) {
  const key = legacySessionKey(repoRoot, comment);
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
  return `legacy-${hash}`;
}

function legacySessionKey(repoRoot, comment) {
  return normalizeReviewTarget(repoRoot, comment.reviewTarget ?? { mode: "working" }).reviewKey;
}

export function repairLegacySessionDuplicates(repoRoot) {
  const groups = new Map();
  for (const session of listReviewSessions(repoRoot).filter((item) => item.legacy)) {
    const key = session.reviewTarget?.reviewKey;
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }

  const mergedSessions = [];
  for (const sessions of groups.values()) {
    const survivor = selectLegacySurvivor(repoRoot, sessions);
    updateReviewSession(repoRoot, survivor.id, {
      title: formatReviewSessionTitle(survivor.reviewTarget, { legacy: true, includeBaseCommit: true }),
    });
    if (sessions.length < 2) continue;
    for (const session of sessions) {
      if (session.id === survivor.id) continue;
      const events = readCommentEvents(repoRoot, session.id);
      const movedEvents = events.map((event) => {
        if (event.type !== "comment_created") return event;
        return {
          ...event,
          comment: {
            ...event.comment,
            sessionId: survivor.id,
            reviewTarget: event.comment.reviewTarget ?? survivor.reviewTarget,
          },
        };
      });
      writeCommentEvents(repoRoot, survivor.id, movedEvents);
      replaceCommentEvents(repoRoot, session.id, []);
      updateReviewSession(repoRoot, session.id, {
        status: "merged",
        mergedInto: survivor.id,
      });
      mergedSessions.push({ from: session.id, into: survivor.id });
    }
  }

  return {
    repairedSessionCount: mergedSessions.length,
    mergedSessions,
  };
}

function selectLegacySurvivor(repoRoot, sessions) {
  return sessions
    .map((session) => ({
      session,
      count: readCommentEvents(repoRoot, session.id).filter((event) => event.type === "comment_created").length,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.session.id.localeCompare(b.session.id);
    })[0].session;
}

export function formatReviewSessionTitle(reviewTarget, options = {}) {
  const prefix = options.legacy ? "Legacy " : "";
  if (reviewTarget.mode === "paper") {
    return `${prefix}${reviewTarget.title || "Paper reading"}`;
  }
  if (reviewTarget.mode === "base") {
    const base = options.includeBaseCommit ? ` (base ${shortSha(reviewTarget.baseCommit)})` : "";
    return `${prefix}Against ${reviewTarget.base || "base"} @ ${shortSha(reviewTarget.headCommit)}${base}`;
  }
  if (reviewTarget.mode === "commit") {
    return `${prefix}Commit ${shortSha(reviewTarget.commitSha || reviewTarget.commit)}`;
  }
  return `${prefix}Working tree @ ${shortSha(reviewTarget.headCommit)}`;
}

function shortSha(value) {
  return value ? String(value).slice(0, 8) : "unknown";
}
