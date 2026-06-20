#!/usr/bin/env node

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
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

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function printUsage() {
  console.log(`inline-chat

Usage:
  inline-chat app-server [--repo .]
  inline-chat serve [--port 48000] [--repo .]
  inline-chat service start [--port 48000] [--repo .]
  inline-chat service restart [--port 48000] [--repo .]
  inline-chat service stop [--port 48000]
  inline-chat service status [--port 48000]
  inline-chat url [--port 48000] [--repo .]
  inline-chat stop [--port 48000]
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

function readBodyFlag(args) {
  return requireFlag(args, "--body").replace(/\\n/g, "\n");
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
  const port = Number(readFlag(args, "--port", process.env.PORT ?? "48000"));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid port: ${readFlag(args, "--port", process.env.PORT ?? "48000")}`);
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

async function existingInlineChatServer(port) {
  try {
    return await assertInlineChatServer(port);
  } catch (error) {
    if (error.message === `No service is listening on port ${port}.`) return null;
    throw error;
  }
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

function screenSessionName(port) {
  return `inline-chat-${port}`;
}

function serviceLogPath(port) {
  return `/tmp/inline-chat-${port}.log`;
}

function servicePidPath(port) {
  return `/tmp/inline-chat-${port}.pid`;
}

function screenListOutput() {
  try {
    return execFileSync("screen", ["-ls"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
}

function hasScreenSession(name) {
  return screenListOutput().split("\n").some((line) => line.includes(`.${name}`) || line.includes(`\t${name}`));
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function processCommand(pid) {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function isInlineChatServeProcess(pid, port) {
  const command = processCommand(pid);
  return command.includes("inline-chat.js")
    && command.includes(" serve")
    && command.includes(`--port ${port}`);
}

function removeServicePid(port) {
  fs.rmSync(servicePidPath(port), { force: true });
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

async function startService(args) {
  const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
  const port = readPort(args);
  const existing = await existingInlineChatServer(port);
  if (existing) {
    console.log(`inline-chat already running: http://localhost:${port}`);
    console.log(`Review URL: ${reviewUrl(repoRoot, port)}`);
    console.log(`Repo: ${repoRoot}`);
    console.log(`PID: ${listListeningPids(port).join(", ") || "unknown"}`);
    return;
  }

  const logPath = serviceLogPath(port);
  const pidPath = servicePidPath(port);
  const output = fs.openSync(logPath, "a");
  const child = spawn(process.execPath, [
    SCRIPT_PATH,
    "serve",
    "--repo",
    repoRoot,
    "--port",
    String(port),
  ], {
    detached: true,
    stdio: ["ignore", output, output],
  });
  child.unref();
  fs.closeSync(output);
  fs.writeFileSync(pidPath, `${child.pid}\n`, "utf8");
  await sleep(1000);
  const started = await existingInlineChatServer(port);
  if (!started) {
    removeServicePid(port);
    throw new Error(`inline-chat service did not start on port ${port}. Check ${logPath}.`);
  }
  console.log(`Started inline-chat service: http://localhost:${port}`);
  console.log(`Review URL: ${reviewUrl(repoRoot, port)}`);
  console.log(`Repo: ${repoRoot}`);
  console.log(`PID: ${listListeningPids(port).join(", ") || "unknown"}`);
  console.log(`Log: ${logPath}`);
  console.log(`PID file: ${pidPath}`);
}

async function stopService(args) {
  const port = readPort(args);
  const sessionName = screenSessionName(port);
  let stoppedServer = null;
  try {
    stoppedServer = await stopServer(port);
  } catch (error) {
    if (error.message !== `No service is listening on port ${port}.`) throw error;
  }
  const pidPath = servicePidPath(port);
  if (!stoppedServer && fs.existsSync(pidPath)) {
    const pid = Number(fs.readFileSync(pidPath, "utf8").trim());
    if (Number.isInteger(pid) && isInlineChatServeProcess(pid, port)) {
      process.kill(pid, "SIGTERM");
      stoppedServer = { port, pids: [String(pid)], repoRoot: "unknown" };
    }
  }
  spawnSync("screen", ["-S", sessionName, "-X", "quit"], { stdio: "ignore" });
  removeServicePid(port);
  if (stoppedServer) {
    console.log(`Stopped inline-chat on port ${stoppedServer.port}: ${stoppedServer.pids.join(", ")}`);
    console.log(`Repo: ${stoppedServer.repoRoot}`);
    return;
  }
  console.log(`No inline-chat service was listening on port ${port}.`);
}

async function serviceStatus(args) {
  const port = readPort(args);
  const sessionName = screenSessionName(port);
  const screen = hasScreenSession(sessionName);
  const pidPath = servicePidPath(port);
  const pids = listListeningPids(port);
  const existing = await existingInlineChatServer(port);
  if (existing) {
    console.log(`inline-chat running: http://localhost:${port}`);
    console.log(`Repo: ${existing.repoRoot}`);
    console.log(`PID: ${pids.join(", ") || "unknown"}`);
    console.log(`PID file: ${fs.existsSync(pidPath) ? pidPath : "not found"}`);
    if (screen) console.log(`Legacy screen: ${sessionName}`);
    return;
  }
  console.log(`inline-chat not running on port ${port}.`);
  console.log(`PID file: ${fs.existsSync(pidPath) ? pidPath : "not found"}`);
  if (screen) console.log(`Legacy screen: ${sessionName}`);
}

async function restartService(args) {
  await stopService(args);
  await sleep(500);
  await startService(args);
}

function reviewUrl(repoRoot, port) {
  const url = new URL(`http://localhost:${port}/`);
  url.searchParams.set("repo", repoRoot);
  return url.toString();
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "serve";

  if (hasFlag(args, "--help") || command === "help") {
    printUsage();
    return;
  }

  if (command === "app-server") {
    const repoRoot = resolveRepoRoot(readFlag(args, "--repo", process.env.HOME ?? "."));
    const server = await startServer({ repoRoot, port: 0 });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Unable to resolve inline-chat app server address.");
    }
    console.log(JSON.stringify({
      event: "ready",
      baseUrl: `http://127.0.0.1:${address.port}`,
      repoRoot,
    }));
    await new Promise((resolve) => {
      const close = () => server.close(resolve);
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
    });
    return;
  }

  if (command === "serve") {
    const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
    const port = readPort(args);
    const existing = await existingInlineChatServer(port);
    if (existing) {
      console.log(`inline-chat service: http://localhost:${port}`);
      console.log(`Review URL: ${reviewUrl(repoRoot, port)}`);
      console.log(`Repo: ${repoRoot}`);
      return;
    }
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

  if (command === "service") {
    const subcommand = args[1] ?? "status";
    const serviceArgs = args.slice(2);
    if (subcommand === "start") {
      await startService(serviceArgs);
      return;
    }
    if (subcommand === "stop") {
      await stopService(serviceArgs);
      return;
    }
    if (subcommand === "restart") {
      await restartService(serviceArgs);
      return;
    }
    if (subcommand === "status") {
      await serviceStatus(serviceArgs);
      return;
    }
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (command === "url") {
    const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
    console.log(reviewUrl(repoRoot, readPort(args)));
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
    const body = readBodyFlag(args);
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
      body: readBodyFlag(args),
      author: readFlag(args, "--author", "codex"),
    });
    output(comment, asJson);
    return;
  }

  if (subcommand === "update") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    const comment = updateMessage(repoRoot, id, {
      body: readBodyFlag(args),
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
