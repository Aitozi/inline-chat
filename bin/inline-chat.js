#!/usr/bin/env node

import { startServer } from "../server/index.js";
import {
  addReply,
  changeStatus,
  createComment,
  getComment,
  listComments,
  resolveRepoRoot,
} from "../src/comments.js";

function printUsage() {
  console.log(`inline-chat

Usage:
  inline-chat serve [--port 48231] [--repo .]
  inline-chat comments list [--open] [--json] [--repo .]
  inline-chat comments show <id> [--json] [--repo .]
  inline-chat comments create --file <path> --line <n> --body <text> [--repo .]
  inline-chat comments reply <id> --body <text> [--repo .]
  inline-chat comments resolve <id> [--repo .]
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

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "serve";

  if (hasFlag(args, "--help") || command === "help") {
    printUsage();
    return;
  }

  if (command === "serve") {
    const repoRoot = resolveRepoRoot(readFlag(args, "--repo", "."));
    const port = Number(readFlag(args, "--port", process.env.PORT ?? "48231"));
    const server = await startServer({ repoRoot, port });
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`inline-chat review UI: http://localhost:${actualPort}`);
    console.log(`Repo: ${repoRoot}`);
    await new Promise((resolve) => {
      const close = () => server.close(resolve);
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
    });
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
    });
    output(comments, asJson);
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

  if (subcommand === "resolve") {
    const id = args[2];
    if (!id) throw new Error("Missing comment id.");
    const comment = changeStatus(repoRoot, id, "resolved");
    output(comment, asJson);
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
