import { spawn } from "node:child_process";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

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

export function buildCodexCommentPrompt({ repoRoot, session, comment }) {
  const latest = comment.thread.at(-1);
  const reviewTarget = session?.reviewTarget ?? comment.reviewTarget;
  const locationLabel = reviewTarget?.mode === "paper"
    ? `Paper: ${reviewTarget.title || reviewTarget.paperId || ""}, anchor ${comment.filePath}:${comment.currentStartLine ?? comment.startLine}`
    : `File: ${comment.filePath}:${comment.currentStartLine ?? comment.startLine}`;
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
    "Please inspect this inline-chat comment and reply through the inline-chat CLI.",
    reviewTarget?.mode === "paper"
      ? "Use the imported paper markdown and nearby context. Discuss the paper; do not modify repository code unless explicitly asked."
      : "Use the existing repository and session context. Modify code when the comment requests an action.",
  ].join("\n");
}

export function createCodexNotifier(options = {}) {
  return new CodexAppServerNotifier(options);
}

class CodexAppServerNotifier {
  constructor({
    codexBin = process.env.INLINE_CHAT_CODEX_BIN || "codex",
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

  notifyCommentReply({ threadId, repoRoot, session, comment }) {
    const prompt = buildCodexCommentPrompt({ repoRoot, session, comment });
    return this.enqueue(async () => {
      await this.ensureInitialized();
      await this.request("thread/resume", { threadId });
      const result = await this.request("turn/start", {
        threadId,
        cwd: repoRoot,
        input: [{ type: "text", text: prompt }],
      });
      return {
        ok: true,
        threadId,
        turnId: result?.turn?.id ?? result?.turnId ?? null,
      };
    });
  }

  enqueue(task) {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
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
