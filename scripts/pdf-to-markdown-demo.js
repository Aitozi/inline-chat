import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importPdfPaper, readPaperMarkdown } from "../src/papers.js";

const inputPath = process.argv[2];
const outputPath = process.argv[3] ?? path.resolve("tmp", "paper-demo.md");

if (!inputPath) {
  console.error("Usage: node scripts/pdf-to-markdown-demo.js <paper.pdf> [output.md]");
  process.exit(1);
}

const absoluteInput = path.resolve(inputPath);
if (!fs.existsSync(absoluteInput)) {
  console.error(`PDF not found: ${absoluteInput}`);
  process.exit(1);
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "inline-paper-demo-"));
const paper = await importPdfPaper(workspace, {
  fileName: path.basename(absoluteInput),
  dataBase64: fs.readFileSync(absoluteInput).toString("base64"),
  extractImages: false,
});
const markdown = readPaperMarkdown(workspace, paper.id);

fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
fs.writeFileSync(outputPath, markdown, "utf8");

console.log(JSON.stringify({
  input: absoluteInput,
  output: path.resolve(outputPath),
  title: paper.title,
  pages: paper.pageCount,
  markdownBytes: Buffer.byteLength(markdown),
}, null, 2));
