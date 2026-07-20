import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const CODEX_FALLBACK_BINS = [
  "/Applications/Codex.app/Contents/Resources/codex",
  "/opt/homebrew/bin/codex",
  "/usr/local/bin/codex",
];

export function normalizeCodexThreadId(value) {
  const threadId = typeof value === "string" ? value.trim() : "";
  if (!threadId) return "";
  if (!/^[A-Za-z0-9:_-]+$/.test(threadId)) {
    const error = new Error("Codex thread id can contain only letters, numbers, colon, underscore, or dash.");
    error.statusCode = 400;
    throw error;
  }
  return threadId;
}

export function buildCodexThreadName({ repoRoot, session } = {}) {
  const sessionTitle = typeof session?.title === "string" ? session.title.trim() : "";
  const repoName = typeof repoRoot === "string" ? path.basename(repoRoot) : "";
  const subject = sessionTitle || repoName || "review";
  return `inline-chat-review: ${subject}`;
}

export function buildCodexCommentPrompt({ repoRoot, session, comment, replyBaseUrl }) {
  const latest = comment.thread.at(-1);
  const reviewTarget = session?.reviewTarget ?? comment.reviewTarget;
  const replyApiUrl = buildReplyApiUrl({ replyBaseUrl, repoRoot, commentId: comment.id });
  const locationLabel = `File: ${comment.filePath}:${comment.currentStartLine ?? comment.startLine}`;
  return [
    `Repo: ${repoRoot}`,
    `Review session: ${session?.id ?? comment.sessionId ?? ""}`,
    `Review target: ${JSON.stringify(reviewTarget)}`,
    `Comment id: ${comment.id}`,
    `Comment intent: ${comment.intent}`,
    locationLabel,
    comment.selectedText ? `Selected text: ${comment.selectedText}` : "",
    comment.contextBefore?.length ? `Context before:\n${comment.contextBefore.join("\n")}` : "",
    comment.contextAfter?.length ? `Context after:\n${comment.contextAfter.join("\n")}` : "",
    "",
    "Latest user reply:",
    latest?.body ?? "",
    "",
    "Please inspect this inline-chat comment and reply back to inline-chat.",
    replyApiUrl ? [
      "Prefer this HTTP API so the reply works even when the inline-chat CLI or node is unavailable:",
      `POST ${replyApiUrl}`,
      'JSON body: {"author":"codex","notifyCodex":false,"body":"<reply body>"}',
    ].join("\n") : "Use the inline-chat CLI if it is available.",
    "Use the existing repository and session context. Modify code when the comment requests an action.",
  ].join("\n");
}

function buildReplyApiUrl({ replyBaseUrl, repoRoot, commentId }) {
  if (!replyBaseUrl || !commentId) return "";
  const url = new URL(`/api/comments/${encodeURIComponent(commentId)}/reply`, replyBaseUrl);
  url.searchParams.set("repo", repoRoot);
  return url.toString();
}

export function createCodexNotifier(options = {}) {
  return new CodexAppServerNotifier(options);
}

export function resolveCodexBin({ env = process.env, fallbackBins = CODEX_FALLBACK_BINS } = {}) {
  if (env.INLINE_CHAT_CODEX_BIN) return env.INLINE_CHAT_CODEX_BIN;
  if (env.CODEX_BIN) return env.CODEX_BIN;

  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    const candidate = path.join(dir || ".", "codex");
    if (isExecutable(candidate)) return candidate;
  }
  for (const candidate of fallbackBins) {
    if (isExecutable(candidate)) return candidate;
  }
  return "codex";
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

class CodexAppServerNotifier {
  constructor({
    codexBin = resolveCodexBin(),
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    spawnImpl = spawn,
    log = console.warn,
  } = {}) {
    this.codexBin = codexBin;
    this.requestTimeoutMs = requestTimeoutMs;
    this.spawnImpl = spawnImpl;
    this.log = log;
    this.proc = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.initialized = null;
    this.queue = Promise.resolve();
  }

  notifyCommentReply({
    threadId,
    repoRoot,
    session,
    comment,
    replyBaseUrl,
    onThreadStarted,
    shouldStart,
    waitUntilComplete,
  }) {
    const prompt = buildCodexCommentPrompt({ repoRoot, session, comment, replyBaseUrl });
    const notification = this.enqueueNotification(async ({ resolve, reject }) => {
      let notification = null;
      try {
        if (shouldStart && !await shouldStart()) {
          notification = { ok: false, skipped: true };
          resolve(notification);
          return;
        }
        await this.ensureInitialized();
        const activeThreadId = await this.resolveThreadId({ threadId, repoRoot, session, onThreadStarted });
        const result = await this.request("turn/start", {
          threadId: activeThreadId,
          cwd: repoRoot,
          input: [{ type: "text", text: prompt }],
        });
        notification = {
          ok: true,
          threadId: activeThreadId,
          turnId: result?.turn?.id ?? result?.turnId ?? null,
        };
        resolve(notification);
      } catch (error) {
        reject(error);
        return;
      }
    });
    if (!waitUntilComplete) return notification;
    return notification.then((result) => {
      if (!result?.ok) return result;
      void Promise.resolve(waitUntilComplete(result)).catch((error) => {
        this.log(`[inline-chat] Codex notification completion wait failed: ${error.message}`);
      });
      return result;
    });
  }

  async resolveThreadId({ threadId, repoRoot, session, onThreadStarted }) {
    if (threadId) {
      try {
        await this.request("thread/resume", { threadId });
        return threadId;
      } catch (error) {
        this.log(`[inline-chat] Codex thread ${threadId} could not be resumed; starting a new thread: ${error.message}`);
      }
    }
    const freshThreadId = await this.startThread({ repoRoot, session });
    await onThreadStarted?.(freshThreadId);
    return freshThreadId;
  }

  async startThread({ repoRoot, session }) {
    const result = await this.request("thread/start", {
      cwd: repoRoot,
      serviceName: "inline-chat",
      sessionStartSource: "startup",
    });
    const threadId = result?.thread?.id ?? result?.threadId ?? "";
    if (!threadId) throw new Error("Codex thread/start did not return a thread id.");
    try {
      await this.request("thread/name/set", {
        threadId,
        name: buildCodexThreadName({ repoRoot, session }),
      });
    } catch (error) {
      this.log(`[inline-chat] Failed to name Codex thread ${threadId}: ${error.message}`);
    }
    return threadId;
  }

  shutdown() {
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = null;
    this.initialized = null;
    this.rejectAll(new Error("Codex app-server stopped."));
    proc.kill();
  }

  enqueue(task) {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  enqueueNotification(task) {
    let resolveResult;
    let rejectResult;
    const result = new Promise((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    const run = this.queue.then(
      () => task({ resolve: resolveResult, reject: rejectResult }),
      () => task({ resolve: resolveResult, reject: rejectResult }),
    );
    this.queue = run.catch(() => {});
    return result;
  }

  async ensureInitialized() {
    if (this.initialized) return this.initialized;
    this.start();
    this.initialized = (async () => {
      await this.request("initialize", {
        clientInfo: {
          name: "inline_chat",
          title: "inline-chat",
          version: "0.1.0",
        },
      });
      this.sendNotification("initialized", {});
    })();
    return this.initialized;
  }

  start() {
    if (this.proc) return;
    this.proc = this.spawnImpl(this.codexBin, ["app-server"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    this.proc.stdout.on("data", (chunk) => this.handleStdout(chunk.toString("utf8")));
    this.proc.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8").trim();
      if (text) this.log(`[inline-chat] codex app-server: ${text}`);
    });
    this.proc.on("close", (code, signal) => {
      const error = new Error(`codex app-server exited with code ${code}${signal ? ` (${signal})` : ""}.`);
      this.rejectAll(error);
      this.proc = null;
      this.initialized = null;
    });
    this.proc.on("error", (error) => {
      this.rejectAll(error);
      this.proc = null;
      this.initialized = null;
    });
  }

  request(method, params) {
    const id = this.nextId++;
    this.send({ id, method, params });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex request timed out: ${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { method, resolve, reject, timeout });
    });
  }

  sendNotification(method, params) {
    this.send({ method, params });
  }

  send(message) {
    if (!this.proc?.stdin?.writable) {
      throw new Error("Codex app-server is not writable.");
    }
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  handleStdout(chunk) {
    this.buffer += chunk;
    let newlineIndex;
    while ((newlineIndex = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) this.handleLine(line);
    }
  }

  handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id == null) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timeout);
    if (message.error) {
      const error = new Error(message.error.message || `Codex request failed: ${pending.method}`);
      error.code = message.error.code;
      error.data = message.error.data;
      pending.reject(error);
      return;
    }
    pending.resolve(message.result ?? null);
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
