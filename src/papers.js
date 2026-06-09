import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { normalizeRepoPath, resolveGitDir } from "./comments.js";

const PAPER_DIR = "papers";
const MARKDOWN_FILE = "paper.md";
const METADATA_FILE = "paper.json";
const SOURCE_FILE = "source.pdf";
const ASSETS_DIR = "assets";
let pdfJsModule = null;

export function papersRoot(repoRoot) {
  return path.join(resolveGitDir(repoRoot), "inline-chat", PAPER_DIR);
}

export async function importPdfPaper(repoRoot, input = {}) {
  const fileName = sanitizeFileName(input.fileName || "paper.pdf");
  const dataBase64 = String(input.dataBase64 || "").replace(/^data:application\/pdf;base64,/, "");
  if (!dataBase64) {
    const error = new Error("Missing PDF data.");
    error.statusCode = 400;
    throw error;
  }

  const buffer = Buffer.from(dataBase64, "base64");
  if (!isPdf(buffer)) {
    const error = new Error("Uploaded file is not a PDF.");
    error.statusCode = 400;
    throw error;
  }

  const id = crypto.randomUUID();
  const dir = paperDir(repoRoot, id);
  const assetsDir = path.join(dir, ASSETS_DIR);
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(dir, SOURCE_FILE), buffer);

  const parsed = await parsePdf(buffer, {
    paperId: id,
    assetsDir,
    extractImages: input.extractImages !== false,
  });
  const title = parsed.title || titleFromFileName(fileName);
  const markdown = normalizeMarkdown([
    `# ${title}`,
    "",
    `> Imported from \`${fileName}\`. Original PDF: [source.pdf](source.pdf).`,
    "",
    parsed.markdown,
  ].join("\n"));

  const metadata = {
    id,
    title,
    fileName,
    pageCount: parsed.pageCount,
    imageCount: parsed.images.length,
    sourceFile: SOURCE_FILE,
    markdownFile: MARKDOWN_FILE,
    assets: parsed.images,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, MARKDOWN_FILE), markdown, "utf8");
  fs.writeFileSync(path.join(dir, METADATA_FILE), JSON.stringify(metadata, null, 2), "utf8");
  return { ...metadata, markdown };
}

export function getPaper(repoRoot, paperId) {
  const id = normalizePaperId(paperId);
  const file = path.join(paperDir(repoRoot, id), METADATA_FILE);
  if (!fs.existsSync(file)) {
    const error = new Error(`Paper not found: ${paperId}`);
    error.statusCode = 404;
    throw error;
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function readPaperMarkdown(repoRoot, paperId) {
  const id = normalizePaperId(paperId);
  getPaper(repoRoot, id);
  return fs.readFileSync(path.join(paperDir(repoRoot, id), MARKDOWN_FILE), "utf8");
}

export function getPaperReviewFiles(repoRoot, reviewTarget) {
  const paper = getPaper(repoRoot, reviewTarget.paperId);
  const markdown = readPaperMarkdown(repoRoot, paper.id);
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return [{
    oldPath: null,
    newPath: paperMarkdownPath(paper.id),
    path: paperMarkdownPath(paper.id),
    status: "paper",
    kind: "paper",
    paper,
    additions: lines.length,
    deletions: 0,
    hunks: [{
      oldStart: 1,
      oldLines: lines.length,
      newStart: 1,
      newLines: lines.length,
      heading: paper.title,
      lines: lines.map((content, index) => ({
        type: "context",
        oldLine: index + 1,
        newLine: index + 1,
        content,
      })),
    }],
  }];
}

export function paperMarkdownPath(paperId) {
  return `papers/${normalizePaperId(paperId)}/${MARKDOWN_FILE}`;
}

export function paperAssetPath(repoRoot, paperId, relativePath) {
  const id = normalizePaperId(paperId);
  const normalized = normalizeRepoPath(relativePath);
  const baseDir = paperDir(repoRoot, id);
  const fullPath = path.resolve(baseDir, normalized);
  const baseWithSeparator = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (fullPath !== baseDir && !fullPath.startsWith(baseWithSeparator)) {
    const error = new Error(`Path escapes paper directory: ${relativePath}`);
    error.statusCode = 403;
    throw error;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    const error = new Error(`Paper asset not found: ${relativePath}`);
    error.statusCode = 404;
    throw error;
  }
  return fullPath;
}

export function paperFromMarkdownPath(filePath) {
  const match = normalizeRepoPath(filePath).match(/^papers\/([^/]+)\/paper\.md$/);
  return match ? match[1] : null;
}

function paperDir(repoRoot, paperId) {
  return path.join(papersRoot(repoRoot), normalizePaperId(paperId));
}

function normalizePaperId(value) {
  const id = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]+(?:-[A-Za-z0-9_-]+)*$/.test(id)) {
    const error = new Error(`Invalid paper id: ${value}`);
    error.statusCode = 400;
    throw error;
  }
  return id;
}

async function parsePdf(buffer, { paperId, assetsDir, extractImages = true }) {
  const { getDocument } = await loadPdfJs();
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;
  const images = [];
  const pageMarkdown = [];
  let title = "";

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const textLines = await extractTextLines(page);
    if (!title) title = inferTitle(textLines);
    const pageImages = extractImages ? await extractPageImages(page, { pageNumber, assetsDir }) : [];
    images.push(...pageImages);

    pageMarkdown.push(`## Page ${pageNumber}`, "");
    for (const image of pageImages) {
      pageMarkdown.push(`![${image.alt}](${image.path})`, "");
    }
    pageMarkdown.push(...textLines, "");
  }

  if (typeof pdf.cleanup === "function") await pdf.cleanup();
  if (typeof pdf.destroy === "function") await pdf.destroy();
  return {
    title,
    pageCount,
    images,
    markdown: normalizeMarkdown(pageMarkdown.join("\n")),
  };
}

async function extractTextLines(page) {
  const content = await page.getTextContent({ includeMarkedContent: false });
  const positioned = content.items
    .filter((item) => typeof item.str === "string" && item.str.trim())
    .map((item) => ({
      text: item.str.trim(),
      x: item.transform?.[4] ?? 0,
      y: item.transform?.[5] ?? 0,
    }))
    .sort((a, b) => Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x);

  const lines = [];
  for (const item of positioned) {
    const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
    if (line) {
      line.items.push(item);
      line.y = (line.y + item.y) / 2;
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }

  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => line.items.sort((a, b) => a.x - b.x).map((item) => item.text).join(" "))
    .map((line) => line.replace(/\s+([,.;:!?，。；：！？])/g, "$1").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

async function extractPageImages(page, { pageNumber, assetsDir }) {
  const { ImageKind, OPS } = await loadPdfJs();
  const operatorList = await page.getOperatorList();
  const images = [];
  const seen = new Set();

  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const fn = operatorList.fnArray[index];
    const args = operatorList.argsArray[index] ?? [];
    let imageData = null;
    if (fn === OPS.paintImageXObject) {
      const name = args[0];
      if (!name || seen.has(name)) continue;
      seen.add(name);
      imageData = await getPdfObject(page.objs, name);
    } else if (fn === OPS.paintInlineImageXObject) {
      imageData = args[0];
    }
    const png = imageData ? imageToPng(imageData, ImageKind) : null;
    if (!png) continue;
    const fileName = `page-${pageNumber}-image-${images.length + 1}.png`;
    const relativePath = `${ASSETS_DIR}/${fileName}`;
    fs.writeFileSync(path.join(assetsDir, fileName), png);
    images.push({
      page: pageNumber,
      path: relativePath,
      alt: `Page ${pageNumber} image ${images.length + 1}`,
      width: imageData.width,
      height: imageData.height,
    });
  }
  return images;
}

function getPdfObject(objects, name) {
  return new Promise((resolve) => {
    try {
      objects.get(name, (value) => resolve(value));
    } catch {
      resolve(null);
    }
  });
}

function imageToPng(image, ImageKind) {
  if (!image?.data || !image.width || !image.height) return null;
  const png = new PNG({ width: image.width, height: image.height });
  const data = image.data;
  if (image.kind === ImageKind.RGBA_32BPP) {
    for (let source = 0, target = 0; source < data.length && target < png.data.length; source += 4, target += 4) {
      png.data[target] = data[source];
      png.data[target + 1] = data[source + 1];
      png.data[target + 2] = data[source + 2];
      png.data[target + 3] = data[source + 3];
    }
    return PNG.sync.write(png);
  }
  if (image.kind === ImageKind.RGB_24BPP) {
    for (let source = 0, target = 0; source < data.length && target < png.data.length; source += 3, target += 4) {
      png.data[target] = data[source];
      png.data[target + 1] = data[source + 1];
      png.data[target + 2] = data[source + 2];
      png.data[target + 3] = 255;
    }
    return PNG.sync.write(png);
  }
  if (image.kind === ImageKind.GRAYSCALE_1BPP) {
    for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
      const byte = data[pixel >> 3] ?? 0;
      const bit = 7 - (pixel & 7);
      const value = (byte & (1 << bit)) ? 255 : 0;
      const target = pixel * 4;
      png.data[target] = value;
      png.data[target + 1] = value;
      png.data[target + 2] = value;
      png.data[target + 3] = 255;
    }
    return PNG.sync.write(png);
  }
  return null;
}

function inferTitle(lines) {
  return lines.find((line) => line.length >= 8 && line.length <= 180) ?? "";
}

function titleFromFileName(fileName) {
  return fileName.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ").trim() || "Imported paper";
}

function sanitizeFileName(fileName) {
  return path.basename(String(fileName)).replace(/[^\w.\- ()\u4e00-\u9fff]/g, "_") || "paper.pdf";
}

function isPdf(buffer) {
  return buffer.subarray(0, 5).toString("utf8") === "%PDF-";
}

async function loadPdfJs() {
  if (pdfJsModule) return pdfJsModule;
  const canvas = await import("@napi-rs/canvas");
  globalThis.DOMMatrix ??= canvas.DOMMatrix;
  globalThis.ImageData ??= canvas.ImageData;
  globalThis.Path2D ??= canvas.Path2D;
  pdfJsModule = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfJsModule;
}

function normalizeMarkdown(markdown) {
  return markdown
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n";
}
