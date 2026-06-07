#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { startServer } from "../server/index.js";
import {
  addReply,
  changeStatus,
  createComment,
  deleteComment,
  getComment,
  listComments,
  resolveRepoRoot,
  updateMessage,
} from "../src/comments.js";
import { migrateLegacyCommentsToSessions } from "../src/sessions.js";

function printUsage() {
  console.log(`inline-chat

Usage:
  inline-chat serve [--port 48231] [--repo .]
  inline-chat url [--port 48231] [--repo .] [--codex-thread <id>]
  inline-chat stop [--port 48231]
  inline-chat comments list [--open] [--json] [--session <id>] [--repo .]
  inline-chat comments watch [--json] [--once] [--include-existing] [--interval 2] [--session <id>] [--repo .]
  inline-chat comments migrate [--json] [--repo .]
  inline-chat comments show <id> [--json] [--repo .]
  inline-chat comments create --file <path> --line <n> --body <text> [--intent question|task] [--session <id>] [--repo .]
  inline-chat comments reply <id> --body <text> [--repo .]
  inline-chat comments update <id> --body <text> [--message <message-id>] [--repo .]
  inline-chat comments resolve <id> [--repo .]
  inline-chat comments delete <id> [--repo .]
`);
}

function readFlag(args, name, fallback = undefined) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1] ?? fallback;
}

function hasFlag(args, name) {
  return args.includes(name);
}

function requireFlag(args, name) {
  const value = readFlag(args, name);
  if (!value) {
    throw new Error(`Missing required flag: ${name}`);
  }
  return value;
}

function output(value, asJson) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      console.log("No comments.");
      return;
    }
    for (const item of value) {
      const location = `${item.filePath}:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}`;
      const firstMessage = item.thread[0]?.body ?? "";
      console.log(`[${item.status}] ${item.id} ${location}`);
      console.log(`  ${firstMessage.replace(/\n/g, "\n  ")}`);
    }
    return;
  }
  console.log(JSON.stringify(value, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pendingUserComments(repoRoot, seen, filters = {}) {
  return listComments(repoRoot, { status: "open", ...filters }).filter((comment) => {
    const latest = comment.thread.at(-1);
    if (!latest || latest.author === "codex") return false;
    const key = `${comment.id}:${latest.id}:${comment.status}`;
    if (seen.has(key)) return false;
    return true;
  });
}

function markSeen(comments, seen) {
  for (const comment of comments) {
    const latest = comment.thread.at(-1);
    if (latest) seen.add(`${comment.id}:${latest.id}:${comment.status}`);
  }
}

async function watchComments(repoRoot, args, asJson) {
  const intervalSeconds = Number(readFlag(args, "--interval", "2"));
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
    throw new Error(`Invalid interval: ${readFlag(args, "--interval", "2")}`);
  }
  const once = hasFlag(args, "--once");
  const sessionId = readFlag(args, "--session");
  const seen = new Set();
  if (!hasFlag(args, "--include-existing")) {
    markSeen(pendingUserComments(repoRoot, seen, { sessionId }), seen);
  }

  while (true) {
    const pending = pendingUserComments(repoRoot, seen, { sessionId });
    if (pending.length > 0) {
      markSeen(pending, seen);
      output(pending, asJson);
      if (once) return;
    } else if (once) {
      output([], asJson);
      return;
    }
    await sleep(intervalSeconds * 1000);
  }
}

function readPort(args) {
  const port = Number(readFlag(args, "--port", process.env.PORT ?? "48231"));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid port: ${readFlag(args, "--port", process.env.PORT ?? "48231")}`);
  }
  return port;
}

async function assertInlineChatServer(port) {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/repo`);
  } catch {
    throw new Error(`No service is listening on port ${port}.`);
  }
  if (!response.ok) {
    throw new Error(`Port ${port} did not return an inline-chat repo response.`);
  }
  const payload = await response.json();
  if (payload.app !== "inline-chat") {
    throw new Error(`Port ${port} is not an inline-chat service.`);
  }
  return payload;
}

function listListeningPids(port) {
  try {
    return execFileSync("lsof", [`-tiTCP:${port}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function stopServer(port) {
  const repo = await assertInlineChatServer(port);
  const pids = listListeningPids(port);
  if (pids.length === 0) {
    throw new Error(`No listening process found for port ${port}.`);
  }
  for (const pid of pids) {
    process.kill(Number(pid), "SIGTERM");
  }
  return { port, pids, repoRoot: repo.repoRoot };
}

function readCodexThreadId(args) {
  return readFlag(args, "--codex-thread", readFlag(args, "--thread", process.env.CODEX_THREAD_ID ?? "")).trim();
}

function assertNoServeCodexThread(args) {
  if (hasFlag(args, "--codex-thread") || hasFlag(args, "--thread")) {
    throw new Error("Codex thread ids belong to review URLs and sessions. Use `inline-chat url --codex-thread <id>`.");
  }
}

function reviewUrl(repoRoot, port, options = {}) {
  const url = new URL(`http://localhost:${port}/`);
  url.searchParams.set("repo", repoRoot);
  if (options.codexThreadId) url.searchParams.set("codexThread", options.codexThreadId);
  return url.toString();
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "serve";

  if (hasFlag(args, "--help") || command === "help") {
    printUsage();
    return;
  }

  if (command === "serve") {
    assertNoServeCodexThread(args);
    const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
    const port = readPort(args);
    const server = await startServer({ repoRoot, port });
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`inline-chat service: http://localhost:${actualPort}`);
    console.log(`Review URL: ${reviewUrl(repoRoot, actualPort)}`);
    console.log(`Repo: ${repoRoot}`);
    await new Promise((resolve) => {
      const close = () => server.close(resolve);
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
    });
    return;
  }

  if (command === "url") {
    const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
    console.log(reviewUrl(repoRoot, readPort(args), { codexThreadId: readCodexThreadId(args) }));
    return;
  }

  if (command === "stop") {
    const result = await stopServer(readPort(args));
    console.log(`Stopped inline-chat on port ${result.port}: ${result.pids.join(", ")}`);
    console.log(`Repo: ${result.repoRoot}`);
    return;
  }

  if (command !== "comments") {
    printUsage();
    process.exitCode = 1;
    return;
  }

  const subcommand = args[1];
  const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
  const asJson = hasFlag(args, "--json");

  if (subcommand === "list") {
    const comments = listComments(repoRoot, {
      status: hasFlag(args, "--open") ? "open" : undefined,
      sessionId: readFlag(args, "--session"),
    });
    output(comments, asJson);
    return;
  }

  if (subcommand === "watch") {
    await watchComments(repoRoot, args, asJson);
    return;
  }

  if (subcommand === "migrate") {
    output(migrateLegacyCommentsToSessions(repoRoot), asJson);
    return;
  }

  if (subcommand === "show") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    output(getComment(repoRoot, id), asJson);
    return;
  }

  if (subcommand === "create") {
    const filePath = requireFlag(args, "--file");
    const body = requireFlag(args, "--body");
    const startLine = Number(requireFlag(args, "--line"));
    const comment = createComment(repoRoot, {
      filePath,
      startLine,
      endLine: Number(readFlag(args, "--end-line", String(startLine))),
      side: readFlag(args, "--side", "working"),
      sessionId: readFlag(args, "--session"),
      intent: readFlag(args, "--intent", "question"),
      body,
      author: "user",
    });
    output(comment, asJson);
    return;
  }

  if (subcommand === "reply") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    const comment = addReply(repoRoot, id, {
      body: requireFlag(args, "--body"),
      author: readFlag(args, "--author", "codex"),
    });
    output(comment, asJson);
    return;
  }

  if (subcommand === "update") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    const comment = updateMessage(repoRoot, id, {
      body: requireFlag(args, "--body"),
      messageId: readFlag(args, "--message"),
    });
    output(comment, asJson);
    return;
  }

  if (subcommand === "resolve") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    const comment = changeStatus(repoRoot, id, "resolved");
    output(comment, asJson);
    return;
  }

  if (subcommand === "delete") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    const comment = deleteComment(repoRoot, id);
    output({ deleted: true, comment }, asJson);
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
