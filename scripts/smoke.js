import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  addReply,
  changeStatus,
  createComment,
  listComments,
  resolveRepoRoot,
} from "../src/comments.js";
import { listRepoFiles, readTextFile } from "../src/git.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-talk-"));
execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
fs.writeFileSync(path.join(dir, "sample.js"), "const value = 1;\nconsole.log(value);\n", "utf8");

assert.equal(fs.realpathSync(resolveRepoRoot(dir)), fs.realpathSync(dir));
assert.deepEqual(listRepoFiles(dir), ["sample.js"]);
assert.equal(readTextFile(dir, "sample.js").includes("console.log"), true);

const comment = createComment(dir, {
  filePath: "sample.js",
  startLine: 1,
  body: "Please rename this.",
});
addReply(dir, comment.id, { body: "Renamed locally.", author: "codex" });
changeStatus(dir, comment.id, "resolved");

const comments = listComments(dir);
assert.equal(comments.length, 1);
assert.equal(comments[0].status, "resolved");
assert.equal(comments[0].thread.length, 2);

console.log("smoke ok");
