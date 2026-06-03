import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { normalizeRepoPath, resolveRepoFile } from "./comments.js";

const IGNORED_DIRS = new Set([".git", "node_modules", ".inline-review"]);
const TEXT_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".css",
  ".go",
  ".h",
  ".html",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".md",
  ".mjs",
  ".py",
  ".rs",
  ".sh",
  ".sql",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
]);

function runGit(repoRoot, args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

export function getRepoInfo(repoRoot) {
  let branch = null;
  let head = null;
  try {
    branch = runGit(repoRoot, ["branch", "--show-current"]) || "HEAD";
    head = runGit(repoRoot, ["rev-parse", "--short", "HEAD"]);
  } catch {
    // Empty repositories have no HEAD yet.
  }
  return { repoRoot, branch, head };
}

export function getStatus(repoRoot) {
  try {
    return runGit(repoRoot, ["status", "--short"]) || "";
  } catch {
    return "";
  }
}

export function getDiff(repoRoot) {
  try {
    return runGit(repoRoot, ["diff", "--"]);
  } catch {
    return "";
  }
}

export function listRepoFiles(repoRoot) {
  const paths = new Set();
  try {
    for (const line of runGit(repoRoot, ["ls-files", "--cached", "--others", "--exclude-standard"]).split("\n")) {
      if (line) paths.add(normalizeRepoPath(line));
    }
  } catch {
    walk(repoRoot, repoRoot, paths);
  }
  if (paths.size === 0) walk(repoRoot, repoRoot, paths);
  return [...paths].sort();
}

function walk(repoRoot, current, paths) {
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      walk(repoRoot, fullPath, paths);
      continue;
    }
    if (entry.isFile()) {
      paths.add(normalizeRepoPath(path.relative(repoRoot, fullPath)));
    }
  }
}

export function readTextFile(repoRoot, filePath) {
  const fullPath = resolveRepoFile(repoRoot, filePath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`File not found: ${filePath}`);
  }
  const extension = path.extname(fullPath).toLowerCase();
  const buffer = fs.readFileSync(fullPath);
  if (!TEXT_EXTENSIONS.has(extension) && buffer.includes(0)) {
    throw new Error(`File appears to be binary: ${filePath}`);
  }
  return buffer.toString("utf8");
}
