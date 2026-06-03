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
    timeout: 15000,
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

export function getReviewDiff(repoRoot, review = {}) {
  const rawDiff = getReviewDiffText(repoRoot, review);
  return parseUnifiedDiff(rawDiff);
}

export function getReviewDiffText(repoRoot, review = {}) {
  const commonArgs = ["--no-ext-diff", "--unified=4", "--diff-filter=ACMRT", "--"];
  try {
    if (review.mode === "commit" && review.commit) {
      return runGit(repoRoot, [
        "show",
        "--format=",
        "--no-ext-diff",
        "--unified=4",
        "--diff-filter=ACMRT",
        review.commit,
        "--",
      ]);
    }
    if (review.mode === "base" && review.base) {
      ensureBaseRef(repoRoot, review.base);
      return runGit(repoRoot, ["diff", "--no-ext-diff", "--unified=4", "--diff-filter=ACMRT", review.base, "--"]);
    }
    return runGit(repoRoot, ["diff", "HEAD", ...commonArgs]);
  } catch {
    return "";
  }
}

export function getReviewRefs(repoRoot) {
  return {
    branches: listBranches(repoRoot, { includeRemoteHeads: false }),
    commits: listRecentCommits(repoRoot),
  };
}

export function listBranches(repoRoot, options = {}) {
  const branches = new Set();
  for (const branch of listBranchGroup(repoRoot, ["branch", "--format=%(refname:short)"])) {
    branches.add(branch);
  }
  for (const branch of listBranchGroup(repoRoot, ["branch", "-r", "--format=%(refname:short)"])) {
    if (!branch.endsWith("/HEAD")) branches.add(branch);
  }
  if (options.includeRemoteHeads) {
    for (const branch of listRemoteHeads(repoRoot)) {
      branches.add(branch);
    }
  }
  return sortBranches([...branches]);
}

export function searchBranches(repoRoot, query, limit = 80) {
  const branches = new Set(listBranches(repoRoot, { includeRemoteHeads: false }));
  for (const branch of listRemoteHeads(repoRoot, query)) {
    branches.add(branch);
  }
  return filterBranches(sortBranches([...branches]), query).slice(0, limit);
}

function sortBranches(branches) {
  return branches.sort((a, b) => {
    const aRemote = a.includes("/");
    const bRemote = b.includes("/");
    if (aRemote !== bRemote) return aRemote ? 1 : -1;
    return a.localeCompare(b);
  });
}

function filterBranches(branches, query) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return branches;
  const exact = [];
  const prefix = [];
  const contains = [];
  for (const branch of branches) {
    const lower = branch.toLowerCase();
    if (lower === normalized) exact.push(branch);
    else if (lower.startsWith(normalized)) prefix.push(branch);
    else if (lower.includes(normalized)) contains.push(branch);
  }
  return [...exact, ...prefix, ...contains];
}

function listBranchGroup(repoRoot, args) {
  try {
    return runGit(repoRoot, args).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function listRemoteHeads(repoRoot, query = "") {
  const branches = [];
  let remotes = [];
  try {
    remotes = runGit(repoRoot, ["remote"]).split("\n").filter(Boolean);
  } catch {
    return branches;
  }
  for (const remote of remotes) {
    try {
      const patterns = remoteHeadPatterns(query);
      const output = runGit(repoRoot, ["ls-remote", "--heads", remote, ...patterns]);
      for (const line of output.split("\n")) {
        const ref = line.split(/\s+/)[1];
        if (!ref?.startsWith("refs/heads/")) continue;
        branches.push(`${remote}/${ref.slice("refs/heads/".length)}`);
      }
    } catch {
      // Ignore unreachable remotes; local and remote-tracking refs still work.
    }
  }
  return branches;
}

function remoteHeadPatterns(query) {
  const normalized = query.trim();
  if (!normalized) return [];
  const withoutRemote = normalized.includes("/") ? normalized.split("/").slice(1).join("/") : normalized;
  return [`*${withoutRemote}*`];
}

export function listRecentCommits(repoRoot, limit = 30) {
  try {
    return runGit(repoRoot, ["log", `--max-count=${limit}`, "--format=%H%x09%h%x09%s"])
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, ...subjectParts] = line.split("\t");
        return { sha, shortSha, subject: subjectParts.join("\t") };
      });
  } catch {
    return [];
  }
}

export function listRepoFiles(repoRoot, review = {}) {
  if (review.mode === "commit" && review.commit) {
    return listCommitFiles(repoRoot, review.commit);
  }
  if (review.mode === "base" && review.base) {
    return listChangedFilesAgainstBase(repoRoot, review.base);
  }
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

export function listChangedFilesAgainstBase(repoRoot, base) {
  const paths = new Set();
  try {
    ensureBaseRef(repoRoot, base);
    for (const line of runGit(repoRoot, ["diff", "--name-only", "--diff-filter=ACMRT", base, "--"]).split("\n")) {
      if (line) paths.add(normalizeRepoPath(line));
    }
  } catch {
    return [];
  }
  return [...paths].sort();
}

function ensureBaseRef(repoRoot, base) {
  try {
    runGit(repoRoot, ["rev-parse", "--verify", "--quiet", base]);
    return;
  } catch {
    // Try fetching remote branch refs that were discovered by ls-remote.
  }

  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0) return;
  const remote = base.slice(0, slashIndex);
  const branch = base.slice(slashIndex + 1);
  if (!remote || !branch) return;

  try {
    runGit(repoRoot, ["fetch", "--quiet", remote, `${branch}:refs/remotes/${remote}/${branch}`]);
  } catch {
    // The caller will handle diff failure by returning an empty result.
  }
}

export function listCommitFiles(repoRoot, commit) {
  try {
    return runGit(repoRoot, ["diff-tree", "--root", "--no-commit-id", "--name-only", "--diff-filter=ACMRT", "-r", commit])
      .split("\n")
      .filter(Boolean)
      .map(normalizeRepoPath)
      .sort();
  } catch {
    return [];
  }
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

export function readTextFile(repoRoot, filePath, review = {}) {
  if (review.mode === "commit" && review.commit) {
    return readTextFileAtCommit(repoRoot, filePath, review.commit);
  }
  const fullPath = resolveRepoFile(repoRoot, filePath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`File not found: ${filePath}`);
  }
  const buffer = fs.readFileSync(fullPath);
  assertTextFile(filePath, buffer);
  return buffer.toString("utf8");
}

export function readTextFileAtCommit(repoRoot, filePath, commit) {
  const normalized = normalizeRepoPath(filePath);
  const buffer = execFileSync("git", ["show", `${commit}:${normalized}`], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "ignore"],
  });
  assertTextFile(normalized, buffer);
  return buffer.toString("utf8");
}

function assertTextFile(filePath, buffer) {
  const extension = path.extname(filePath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(extension) && buffer.includes(0)) {
    throw new Error(`File appears to be binary: ${filePath}`);
  }
}

export function parseUnifiedDiff(rawDiff) {
  const files = [];
  let file = null;
  let hunk = null;

  for (const line of rawDiff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (file) files.push(file);
      file = {
        oldPath: null,
        newPath: null,
        path: null,
        status: "modified",
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      hunk = null;
      continue;
    }
    if (!file) continue;

    if (line.startsWith("new file mode ")) {
      file.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      file.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      file.oldPath = normalizeRepoPath(line.slice("rename from ".length));
      file.status = "renamed";
      continue;
    }
    if (line.startsWith("rename to ")) {
      file.newPath = normalizeRepoPath(line.slice("rename to ".length));
      file.path = file.newPath;
      continue;
    }
    if (line.startsWith("--- ")) {
      const oldPath = parseDiffPath(line.slice(4));
      if (oldPath) file.oldPath = oldPath;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const newPath = parseDiffPath(line.slice(4));
      if (newPath) {
        file.newPath = newPath;
        file.path = newPath;
      } else {
        file.path = file.oldPath;
      }
      continue;
    }

    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunkMatch) {
      hunk = {
        oldStart: Number(hunkMatch[1]),
        oldLines: Number(hunkMatch[2] ?? "1"),
        newStart: Number(hunkMatch[3]),
        newLines: Number(hunkMatch[4] ?? "1"),
        heading: hunkMatch[5].trim(),
        lines: [],
      };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;

    const marker = line[0] ?? " ";
    if (![" ", "+", "-", "\\"].includes(marker)) continue;
    const content = marker === "\\" ? line : line.slice(1);
    if (marker === "+") file.additions += 1;
    if (marker === "-") file.deletions += 1;
    hunk.lines.push({
      type: marker === "+" ? "add" : marker === "-" ? "delete" : marker === "\\" ? "meta" : "context",
      content,
    });
  }

  if (file) files.push(file);
  return files
    .filter((item) => item.path && item.status !== "deleted")
    .map(withLineNumbers);
}

function parseDiffPath(value) {
  if (value === "/dev/null") return null;
  return normalizeRepoPath(value.replace(/^[ab]\//, ""));
}

function withLineNumbers(file) {
  for (const hunk of file.hunks) {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (line.type === "add") {
        line.oldLine = null;
        line.newLine = newLine++;
      } else if (line.type === "delete") {
        line.oldLine = oldLine++;
        line.newLine = null;
      } else if (line.type === "context") {
        line.oldLine = oldLine++;
        line.newLine = newLine++;
      } else {
        line.oldLine = null;
        line.newLine = null;
      }
    }
  }
  return file;
}
