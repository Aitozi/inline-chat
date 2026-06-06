const repoParam = new URLSearchParams(window.location.search).get("repo") ?? "";
const storagePrefix = `inline-chat.${repoParam || "default"}.review`;
const DIFF_AUTO_COLLAPSE_CHANGED_LINE_THRESHOLD = 300;

const state = {
  repoParam,
  repo: null,
  refs: { branches: [], commits: [] },
  diffFiles: [],
  activeFile: null,
  comments: [],
  currentReviewTarget: null,
  showStatus: "open",
  review: {
    mode: localStorage.getItem(`${storagePrefix}.mode`) ?? "working",
    base: localStorage.getItem(`${storagePrefix}.base`) ?? "",
    commit: localStorage.getItem(`${storagePrefix}.commit`) ?? "",
  },
  collapsedFolders: new Set(),
  collapsedDiffFiles: new Set(),
  expandedDiffFiles: new Set(),
  branchSearchToken: 0,
  branchSearchTimer: null,
};

const elements = {
  appShell: document.querySelector("#appShell"),
  repoLauncher: document.querySelector("#repoLauncher"),
  repoForm: document.querySelector("#repoForm"),
  repoInput: document.querySelector("#repoInput"),
  repoFormError: document.querySelector("#repoFormError"),
  repoMeta: document.querySelector("#repoMeta"),
  refreshButton: document.querySelector("#refreshButton"),
  openOnlyButton: document.querySelector("#openOnlyButton"),
  allCommentsButton: document.querySelector("#allCommentsButton"),
  reviewMode: document.querySelector("#reviewMode"),
  baseRef: document.querySelector("#baseRef"),
  baseResults: document.querySelector("#baseResults"),
  commitRef: document.querySelector("#commitRef"),
  baseControl: document.querySelector("#baseControl"),
  commitControl: document.querySelector("#commitControl"),
  fileCount: document.querySelector("#fileCount"),
  fileList: document.querySelector("#fileList"),
  activeFile: document.querySelector("#activeFile"),
  lineCount: document.querySelector("#lineCount"),
  editor: document.querySelector("#editor"),
  commentsList: document.querySelector("#commentsList"),
  commentFormTemplate: document.querySelector("#commentFormTemplate"),
};

if (!state.repoParam) {
  showRepoLauncher();
} else {
  await startReview();
}

function showRepoLauncher() {
  elements.appShell.hidden = true;
  elements.repoLauncher.hidden = false;
  elements.repoInput.value = localStorage.getItem("inline-chat.lastRepo") ?? "";
  elements.repoInput.focus();
}

async function startReview() {
  elements.repoLauncher.hidden = true;
  elements.appShell.hidden = false;
  await refresh();
}

elements.repoForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = elements.repoInput.value.trim();
  if (!input) {
    showRepoError("Enter a repository directory.");
    return;
  }
  elements.repoFormError.hidden = true;
  try {
    const payload = await getJson(`/api/resolve-repo?repo=${encodeURIComponent(input)}`);
    localStorage.setItem("inline-chat.lastRepo", payload.repoRoot);
    const url = new URL(window.location.href);
    url.searchParams.set("repo", payload.repoRoot);
    window.location.href = url.toString();
  } catch (error) {
    showRepoError(error.message);
  }
});

function showRepoError(message) {
  elements.repoFormError.textContent = message;
  elements.repoFormError.hidden = false;
}

elements.refreshButton.addEventListener("click", () => refresh());
elements.openOnlyButton.addEventListener("click", () => setStatusFilter("open"));
elements.allCommentsButton.addEventListener("click", () => setStatusFilter(undefined));
elements.reviewMode.addEventListener("change", () => {
  state.review.mode = elements.reviewMode.value;
  persistReview();
  refresh();
});
elements.baseRef.addEventListener("input", scheduleBaseResults);
elements.baseRef.addEventListener("keyup", scheduleBaseResults);
elements.baseRef.addEventListener("focus", () => {
  scheduleBaseResults(0);
});
elements.baseRef.addEventListener("click", () => {
  elements.baseRef.select();
  scheduleBaseResults(0);
});
elements.baseRef.addEventListener("keydown", handleBaseKeydown);
document.addEventListener("click", (event) => {
  if (!elements.baseControl.contains(event.target)) hideBaseResults();
});
elements.commitRef.addEventListener("change", () => {
  state.review.commit = elements.commitRef.value;
  persistReview();
  refresh();
});
elements.editor.addEventListener("scroll", updateActiveFileFromScroll);

async function refresh() {
  const repo = await getJson("/api/repo");

  state.repo = repo;
  ensureReviewDefaults({ allowMissingBase: true });

  const diff = await getJson(`/api/review-diff?${reviewParams()}`);
  state.diffFiles = diff.files;
  state.currentReviewTarget = diff.review;
  const [currentComments, allComments] = await Promise.all([
    getJson(`/api/comments?${commentParams()}`),
    getJson(`/api/comments?${commentParams({ scope: "all" })}`),
  ]);
  state.comments = annotateComments(currentComments.comments, allComments.comments);
  if (state.activeFile && !state.diffFiles.some((file) => file.path === state.activeFile)) {
    state.activeFile = null;
  }

  renderRepo();
  renderReviewControls();
  renderFiles();
  renderCommentsPanel();
  renderDiff();
  loadReviewRefs();
}

async function loadReviewRefs() {
  const refs = await getJson("/api/review-refs");
  state.refs = refs;
  ensureReviewDefaults();
  renderReviewControls();
}

function ensureReviewDefaults(options = {}) {
  if (!options.allowMissingBase && !state.refs.branches.includes(state.review.base)) {
    state.review.base = defaultBaseRef();
  }
  if (!state.refs.commits.some((commit) => commit.sha === state.review.commit)) {
    state.review.commit = state.refs.commits[0]?.sha ?? "";
  }
  if (!["working", "base", "commit"].includes(state.review.mode)) {
    state.review.mode = "working";
  }
  persistReview();
}

function defaultBaseRef() {
  const branch = state.repo?.branch;
  const shortBranch = branch?.split("/").at(-1);
  return state.refs.branches.find((item) => item === `origin/${branch}`)
    ?? state.refs.branches.find((item) => item === `origin/${shortBranch}`)
    ?? state.refs.branches.find((item) => item === "origin/main")
    ?? state.refs.branches.find((item) => item === "origin/paimon-1.1")
    ?? state.refs.branches.find((item) => item === "main" && item !== branch)
    ?? state.refs.branches.find((item) => item === "paimon-1.1" && item !== branch)
    ?? state.refs.branches.find((item) => item !== branch)
    ?? state.refs.branches[0]
    ?? "";
}

function persistReview() {
  localStorage.setItem(`${storagePrefix}.mode`, state.review.mode);
  localStorage.setItem(`${storagePrefix}.base`, state.review.base);
  localStorage.setItem(`${storagePrefix}.commit`, state.review.commit);
}

function reviewParams() {
  const params = new URLSearchParams({ mode: state.review.mode });
  if (state.review.mode === "base" && state.review.base) params.set("base", state.review.base);
  if (state.review.mode === "commit" && state.review.commit) params.set("commit", state.review.commit);
  return params.toString();
}

function commentParams(extra = {}) {
  const params = new URLSearchParams(reviewParams());
  if (state.showStatus) params.set("status", state.showStatus);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) params.set(key, value);
  }
  return params.toString();
}

function setStatusFilter(status) {
  state.showStatus = status;
  elements.openOnlyButton.classList.toggle("is-active", status === "open");
  elements.allCommentsButton.classList.toggle("is-active", !status);
  refresh();
}

function renderRepo() {
  const branch = state.repo.branch ?? "unknown";
  const head = state.repo.head ? `@ ${state.repo.head}` : "";
  const totals = diffTotals();
  elements.repoMeta.replaceChildren(
    el("span", { className: "repo-path", title: state.repo.repoRoot }, state.repo.repoRoot),
    el("span", { className: "branch-badge", title: `Current branch: ${branch}` }, branch),
    head ? el("span", { className: "repo-head" }, head) : undefined,
    el("span", { className: "repo-stats" }, `+${totals.additions} -${totals.deletions}`),
  );
}

function diffTotals() {
  return state.diffFiles.reduce((total, file) => ({
    additions: total.additions + file.additions,
    deletions: total.deletions + file.deletions,
  }), { additions: 0, deletions: 0 });
}

function renderReviewControls() {
  elements.reviewMode.value = state.review.mode;
  elements.baseControl.hidden = state.review.mode !== "base";
  elements.commitControl.hidden = state.review.mode !== "commit";
  elements.baseRef.value = state.review.base;
  hideBaseResults();
  elements.commitRef.replaceChildren(
    ...state.refs.commits.map((commit) => el(
      "option",
      { value: commit.sha },
      `${commit.shortSha} ${commit.subject}`,
    )),
  );
  elements.commitRef.value = state.review.commit;
}

function handleBaseKeydown(event) {
  if (event.key === "Escape") {
    hideBaseResults();
    return;
  }
  if (event.key !== "Enter") return;
  event.preventDefault();
  const query = elements.baseRef.value.trim();
  const match = findBaseMatches(query)[0] ?? query;
  if (match) selectBaseRef(match);
}

async function renderBaseResults() {
  if (state.review.mode !== "base") {
    hideBaseResults();
    return;
  }
  const query = elements.baseRef.value.trim();
  if (!query) {
    hideBaseResults();
    return;
  }

  const token = ++state.branchSearchToken;
  elements.baseResults.replaceChildren();
  elements.baseResults.append(el("div", { className: "branch-empty" }, "Searching branches..."));
  elements.baseResults.hidden = false;

  const payload = await getJson(`/api/branches/search?q=${encodeURIComponent(query)}`);
  if (token !== state.branchSearchToken) return;
  const matches = payload.branches.slice(0, 80);
  state.refs.branches = mergeBranches(state.refs.branches, matches);
  elements.baseResults.replaceChildren();
  if (matches.length === 0) {
    elements.baseResults.append(el("div", { className: "branch-empty" }, "No matching branches"));
  } else {
    for (const branch of matches) {
      const button = el(
        "button",
        { className: "branch-option", type: "button", title: branch },
        el("span", { className: "branch-name" }, branch),
        branch.includes("/") ? el("span", { className: "branch-kind" }, "remote") : el("span", { className: "branch-kind" }, "local"),
      );
      button.addEventListener("click", () => selectBaseRef(branch));
      elements.baseResults.append(button);
    }
  }
  elements.baseResults.hidden = false;
}

function scheduleBaseResults(delay = 250) {
  clearTimeout(state.branchSearchTimer);
  state.branchSearchTimer = setTimeout(() => {
    renderBaseResults();
  }, delay);
}

function mergeBranches(existing, incoming) {
  return [...new Set([...existing, ...incoming])];
}

function findBaseMatches(query) {
  const normalized = query.toLowerCase();
  const exact = [];
  const prefix = [];
  const contains = [];
  for (const branch of state.refs.branches) {
    const lower = branch.toLowerCase();
    if (lower === normalized) exact.push(branch);
    else if (lower.startsWith(normalized)) prefix.push(branch);
    else if (lower.includes(normalized)) contains.push(branch);
  }
  return [...exact, ...prefix, ...contains];
}

function selectBaseRef(branch) {
  state.review.base = branch;
  elements.baseRef.value = branch;
  hideBaseResults();
  persistReview();
  refresh();
}

function hideBaseResults() {
  elements.baseResults.hidden = true;
  elements.baseResults.replaceChildren();
}

function renderFiles() {
  elements.fileList.replaceChildren();
  elements.fileCount.textContent = String(state.diffFiles.length);
  if (state.diffFiles.length === 0) {
    elements.fileList.append(el("div", { className: "muted" }, emptyFilesMessage()));
    return;
  }
  const tree = compactFileTree(buildFileTree(state.diffFiles), true);
  for (const child of sortedTreeChildren(tree.children)) {
    elements.fileList.append(renderTreeNode(child, 0));
  }
}

function emptyFilesMessage() {
  if (state.review.mode === "base") return "No changed files for this base.";
  if (state.review.mode === "commit") return "No files in this commit.";
  return "No working tree changes.";
}

function buildFileTree(files) {
  const root = { name: "", path: "", type: "folder", children: new Map() };
  for (const file of files) {
    const parts = file.path.split("/");
    let node = root;
    parts.forEach((part, index) => {
      const childPath = parts.slice(0, index + 1).join("/");
      const type = index === parts.length - 1 ? "file" : "folder";
      if (!node.children.has(part)) {
        node.children.set(part, {
          name: part,
          path: childPath,
          type,
          file: null,
          children: new Map(),
        });
      }
      node = node.children.get(part);
      if (type === "file") node.file = file;
    });
  }
  return root;
}

function compactFileTree(node, isRoot = false) {
  for (const child of node.children.values()) {
    compactFileTree(child);
  }
  if (node.type !== "folder") return node;

  while (!isRoot && node.children.size === 1) {
    const onlyChild = [...node.children.values()][0];
    if (onlyChild.type !== "folder") break;
    node.name = node.name ? `${node.name}/${onlyChild.name}` : onlyChild.name;
    node.path = onlyChild.path;
    node.children = onlyChild.children;
  }
  node.displayName = compactFolderLabel(node.name);
  return node;
}

function compactFolderLabel(name) {
  const javaMarker = "/src/main/java/";
  const testJavaMarker = "/src/test/java/";
  if (name.includes(javaMarker)) {
    const [prefix, suffix] = name.split(javaMarker);
    return `${prefix}${javaMarker}${suffix.replaceAll("/", ".")}`;
  }
  if (name.includes(testJavaMarker)) {
    const [prefix, suffix] = name.split(testJavaMarker);
    return `${prefix}${testJavaMarker}${suffix.replaceAll("/", ".")}`;
  }
  return name;
}

function sortedTreeChildren(children) {
  return [...children.values()].sort((a, b) => {
    if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function renderTreeNode(node, depth) {
  if (node.type === "folder") {
    const wrapper = el("div", { className: "tree-group" });
    const collapsed = state.collapsedFolders.has(node.path);
    const row = el(
      "button",
      {
        className: "tree-row folder-row",
        type: "button",
        style: `--depth:${depth}`,
        title: node.path,
      },
      el("span", { className: "tree-caret" }, collapsed ? ">" : "v"),
      el("span", { className: "tree-name" }, node.displayName ?? node.name),
    );
    row.addEventListener("click", () => {
      if (collapsed) state.collapsedFolders.delete(node.path);
      else state.collapsedFolders.add(node.path);
      renderFiles();
    });
    wrapper.append(row);
    if (!collapsed) {
      for (const child of sortedTreeChildren(node.children)) {
        wrapper.append(renderTreeNode(child, depth + 1));
      }
    }
    return wrapper;
  }

  const count = state.comments.filter((comment) => comment.filePath === node.path && !comment.outOfScope).length;
  const file = node.file;
  const button = el(
    "button",
    {
      className: `tree-row file-row${state.activeFile === node.path ? " is-active" : ""}`,
      type: "button",
      style: `--depth:${depth}`,
      title: node.path,
      "data-file-path": node.path,
    },
    el("span", { className: `file-kind ${fileKind(node.path)}` }, fileKindLabel(node.path)),
    el("span", { className: "tree-name" }, node.name),
    count ? el("strong", { className: "comment-count" }, String(count)) : "",
  );
  button.addEventListener("click", () => scrollToFile(node.path));
  return button;
}

function renderDiff() {
  elements.activeFile.textContent = reviewTitle();
  elements.lineCount.textContent = `${state.diffFiles.length} files`;
  elements.editor.classList.remove("empty-state");
  elements.editor.replaceChildren();

  if (state.diffFiles.length === 0) {
    elements.editor.classList.add("empty-state");
    elements.editor.append(el("div", {}, emptyFilesMessage()));
    return;
  }

  if (!state.activeFile) state.activeFile = state.diffFiles[0]?.path ?? null;
  for (const file of state.diffFiles) {
    elements.editor.append(renderDiffFile(file));
  }
  updateActiveFileSelection();
}

function reviewTitle() {
  if (state.review.mode === "base") return `Changes against ${state.review.base}`;
  if (state.review.mode === "commit") {
    const commit = state.refs.commits.find((item) => item.sha === state.review.commit);
    return commit ? `Commit ${commit.shortSha}` : "Commit";
  }
  return "Working tree changes";
}

function renderDiffFile(file) {
  const isActive = file.path === state.activeFile;
  const isCollapsed = shouldCollapseDiffFile(file);
  const card = el("section", {
    className: `diff-file${isActive ? " is-active" : ""}${isCollapsed ? " is-collapsed" : ""}`,
    id: fileAnchor(file.path),
    "data-file-path": file.path,
  });
  const collapseButton = el(
    "button",
    {
      className: "diff-collapse",
      type: "button",
      title: isCollapsed ? "Open file" : "Collapse file",
    },
    isCollapsed ? ">" : "^",
  );
  collapseButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleDiffFile(file.path);
  });
  const header = el(
    "div",
    { className: "diff-file-header" },
    collapseButton,
    el("span", { className: "diff-file-path" }, file.path),
    el("span", { className: "diff-file-stats" },
      el("span", { className: "stat-add" }, `+${file.additions}`),
      " ",
      el("span", { className: "stat-delete" }, `-${file.deletions}`),
    ),
  );
  header.addEventListener("click", () => scrollToFile(file.path));
  card.append(header);

  if (isCollapsed) {
    card.append(el("div", { className: "diff-file-placeholder" }, `${changedLineCount(file)} changed lines hidden`));
    return card;
  }

  const body = el("div", { className: "diff-file-body" });
  let previousNewLine = 0;
  for (const hunk of file.hunks) {
    const gap = Math.max(0, hunk.newStart - previousNewLine - 1);
    if (gap > 0) body.append(renderFoldRow(gap));
    for (const line of hunk.lines) {
      body.append(renderDiffLine(file, line));
    }
    previousNewLine = hunk.lines.reduce((lineNumber, line) => line.newLine ?? lineNumber, previousNewLine);
  }
  card.append(body);
  return card;
}

function changedLineCount(file) {
  return file.hunks.reduce((count, hunk) => count + hunk.lines.length, 0);
}

function shouldCollapseDiffFile(file) {
  if (state.expandedDiffFiles.has(file.path)) return false;
  if (state.collapsedDiffFiles.has(file.path)) return true;
  return changedLineCount(file) > DIFF_AUTO_COLLAPSE_CHANGED_LINE_THRESHOLD;
}

function toggleDiffFile(filePath) {
  const file = state.diffFiles.find((item) => item.path === filePath);
  state.activeFile = filePath;
  if (file && shouldCollapseDiffFile(file)) {
    state.expandedDiffFiles.add(filePath);
    state.collapsedDiffFiles.delete(filePath);
  } else {
    state.collapsedDiffFiles.add(filePath);
    state.expandedDiffFiles.delete(filePath);
  }
  renderDiff();
  document.querySelector(`#${cssEscape(fileAnchor(filePath))}`)?.scrollIntoView({ block: "start" });
}

function renderFoldRow(count) {
  return el("div", { className: "diff-fold-row" },
    el("div", { className: "fold-icon" }, "^"),
    el("div", { className: "fold-label" }, `${count} unmodified ${count === 1 ? "line" : "lines"}`),
  );
}

function renderDiffLine(file, line) {
  const targetLine = line.newLine ?? line.oldLine;
  const comments = commentsForLine(file.path, targetLine);
  const row = el("div", {
    className: `diff-line ${line.type}${comments.length ? " has-comment" : ""}`,
    id: line.newLine ? lineAnchor(file.path, line.newLine) : undefined,
  });
  row.append(
    el("div", { className: "old-line-number" }, line.oldLine ?? ""),
    el("div", { className: "new-line-number" }, line.newLine ?? ""),
    line.newLine ? lineCommentButton(file, line) : el("div", { className: "line-comment-spacer" }, ""),
    el("div", { className: "diff-marker" }, lineMarker(line.type)),
    renderCodeCell(file.path, line.content),
  );
  if (comments.length > 0) {
    const inlineContainer = el("div", { className: "line-comments" });
    for (const comment of comments) {
      inlineContainer.append(renderCommentCard(comment));
    }
    row.append(inlineContainer);
  }
  return row;
}

function renderCodeCell(filePath, content) {
  const cell = el("div", { className: "code-text" });
  cell.append(highlightLine(content, filePath));
  return cell;
}

function lineMarker(type) {
  if (type === "add") return "+";
  if (type === "delete") return "-";
  return "";
}

function lineCommentButton(file, line) {
  const button = el("button", {
    className: "line-comment-button",
    type: "button",
    title: `Comment on line ${line.newLine}`,
  }, "+");
  button.addEventListener("click", () => openInlineForm(file, line));
  return button;
}

function openInlineForm(file, line) {
  renderDiff();
  const row = document.querySelector(`#${cssEscape(lineAnchor(file.path, line.newLine))}`);
  if (!row) return;
  let container = row.querySelector(".line-comments");
  if (!container) {
    container = el("div", { className: "line-comments" });
    row.append(container);
  }
  const form = elements.commentFormTemplate.content.firstElementChild.cloneNode(true);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = new FormData(form).get("body").trim();
    if (!body) return;
    await postJson("/api/comments", buildCommentPayload(file, line, body));
    await refresh();
    document.querySelector(`#${cssEscape(lineAnchor(file.path, line.newLine))}`)?.scrollIntoView({ block: "center" });
  });
  form.querySelector('[data-action="cancel"]').addEventListener("click", () => renderDiff());
  container.prepend(form);
  form.querySelector("textarea").focus();
}

function buildCommentPayload(file, line, body) {
  const hunkLines = file.hunks.flatMap((hunk) => hunk.lines);
  const index = hunkLines.indexOf(line);
  return {
    filePath: file.path,
    side: "working",
    startLine: line.newLine,
    endLine: line.newLine,
    selectedText: line.content,
    contextBefore: hunkLines.slice(Math.max(0, index - 3), index).map((item) => item.content),
    contextAfter: hunkLines.slice(index + 1, index + 4).map((item) => item.content),
    reviewTarget: state.currentReviewTarget ?? { ...state.review },
    body,
  };
}

function annotateComments(currentComments, allComments) {
  const currentIds = new Set(currentComments.map((comment) => comment.id));
  const currentById = new Map(currentComments.map((comment) => [comment.id, comment]));
  return allComments.map((comment) => {
    const currentComment = currentById.get(comment.id);
    const merged = currentComment ?? comment;
    const location = locateComment(comment);
    const outOfScope = !currentIds.has(comment.id);
    return {
      ...merged,
      currentStartLine: location?.lineNumber ?? null,
      outOfScope,
      outdated: !outOfScope && (Boolean(merged.targetChanged) || !location),
    };
  });
}

function locateComment(comment) {
  const file = state.diffFiles.find((item) => item.path === comment.filePath);
  if (!file) return null;
  const lines = file.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.newLine !== null);
  const exact = lines.find((line) =>
    line.newLine === comment.startLine
    && (!comment.selectedText || line.content === comment.selectedText)
  );
  if (exact) return { lineNumber: exact.newLine };
  if (!comment.selectedText) return null;
  const fuzzy = lines.find((line) => line.content === comment.selectedText);
  return fuzzy ? { lineNumber: fuzzy.newLine } : null;
}

function renderCommentsPanel() {
  elements.commentsList.replaceChildren();
  if (state.comments.length === 0) {
    elements.commentsList.append(el("div", { className: "muted" }, "No comments."));
    return;
  }
  for (const comment of state.comments) {
    elements.commentsList.append(renderCommentCard(comment));
  }
}

function renderCommentCard(comment, options = {}) {
  const card = el("article", {
    className: `comment-card${comment.status === "resolved" ? " is-resolved" : ""}${comment.outdated ? " is-outdated" : ""}${comment.outOfScope ? " is-out-of-scope" : ""}`,
  });
  const locationLine = comment.currentStartLine ?? comment.startLine;
  const location = el(
    "button",
    { className: "comment-location", type: "button", title: `${comment.filePath}:${locationLine}` },
    `${comment.filePath}:${locationLine}`,
  );
  location.addEventListener("click", () => {
    if (!comment.outOfScope && (!comment.outdated || comment.currentStartLine)) scrollToLine(comment.filePath, locationLine);
  });
  card.append(
    el("div", { className: "comment-card-header" },
      location,
      el("div", { className: "comment-badges" },
        comment.outOfScope ? el("span", { className: "comment-status other" }, "other review") : undefined,
        comment.outdated ? el("span", { className: "comment-status outdated" }, "outdated") : undefined,
        el("span", { className: `comment-status ${comment.status}` }, comment.status),
      ),
    ),
  );

  const thread = el("div", { className: "thread" });
  for (const message of comment.thread) {
    thread.append(renderMessage(message));
  }
  if (!options.compact && comment.status !== "resolved") {
    thread.append(renderReplyForm(comment));
  }
  card.append(thread);

  if (!options.compact && comment.status !== "resolved") {
    const actions = el("div", { className: "comment-actions" });
    const resolveButton = el("button", { type: "button", "data-action": "resolve" }, "Resolve");
    resolveButton.addEventListener("click", async () => {
      await postJson(`/api/comments/${encodeURIComponent(comment.id)}/resolve`, {});
      await refresh();
    });
    actions.append(resolveButton);
    card.append(actions);
  }
  return card;
}

function renderMessage(message) {
  return el("div", { className: `message ${message.author}` },
    el("div", { className: "message-meta" }, `${message.author} · ${formatDate(message.createdAt)}`),
    el("div", { className: "message-body" }, message.body),
  );
}

function renderReplyForm(comment) {
  const form = el("form", { className: "reply-form" },
    el("textarea", { name: "body", rows: "2", placeholder: "Reply as Codex" }),
    el("div", { className: "form-actions" }, el("button", { type: "submit" }, "Reply")),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = new FormData(form).get("body").trim();
    if (!body) return;
    await postJson(`/api/comments/${encodeURIComponent(comment.id)}/reply`, { body, author: "codex" });
    await refresh();
  });
  return form;
}

function commentsForLine(filePath, lineNumber) {
  return state.comments.filter((comment) =>
    comment.filePath === filePath
    && !comment.outOfScope
    && !comment.outdated
    && reviewTargetMatches(comment.reviewTarget)
    && (comment.currentStartLine ?? comment.startLine) <= lineNumber
    && (comment.currentStartLine ?? comment.endLine) >= lineNumber
  );
}

function reviewTargetMatches(target) {
  if (!target) return true;
  if (target.reviewKey && state.currentReviewTarget?.reviewKey) return target.reviewKey === state.currentReviewTarget.reviewKey;
  if (target.mode !== state.review.mode) return false;
  if (target.mode === "base") return target.base === state.review.base;
  if (target.mode === "commit") return target.commit === state.review.commit;
  return true;
}

function updateActiveFileFromScroll() {
  const cards = [...document.querySelectorAll(".diff-file")];
  const editorTop = elements.editor.getBoundingClientRect().top;
  const current = cards.findLast((card) => card.getBoundingClientRect().top <= editorTop + 96) ?? cards[0];
  const path = current?.dataset.filePath;
  if (path && path !== state.activeFile) {
    state.activeFile = path;
    updateActiveFileSelection();
  }
}

function scrollToFile(filePath) {
  state.activeFile = filePath;
  state.expandedDiffFiles.add(filePath);
  state.collapsedDiffFiles.delete(filePath);
  renderDiff();
  document.querySelector(`#${cssEscape(fileAnchor(filePath))}`)?.scrollIntoView({ block: "start" });
  updateActiveFileSelection();
}

function updateActiveFileSelection() {
  for (const button of document.querySelectorAll(".file-row")) {
    button.classList.toggle("is-active", button.dataset.filePath === state.activeFile);
  }
}

function scrollToLine(filePath, lineNumber) {
  scrollToFile(filePath);
  setTimeout(() => {
    document.querySelector(`#${cssEscape(lineAnchor(filePath, lineNumber))}`)?.scrollIntoView({ block: "center" });
  }, 0);
}

function fileAnchor(filePath) {
  return `file-${btoa(unescape(encodeURIComponent(filePath))).replaceAll("=", "")}`;
}

function lineAnchor(filePath, lineNumber) {
  return `${fileAnchor(filePath)}-L${lineNumber}`;
}

function cssEscape(value) {
  return value.replaceAll(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
}

function fileKind(filePath) {
  const extension = filePath.split(".").pop()?.toLowerCase();
  if (extension === "js" || extension === "mjs" || extension === "ts" || extension === "tsx" || extension === "jsx") return "kind-js";
  if (extension === "java") return "kind-java";
  if (extension === "scala") return "kind-scala";
  if (extension === "css") return "kind-css";
  if (extension === "html") return "kind-html";
  if (extension === "md") return "kind-md";
  return "kind-file";
}

function fileKindLabel(filePath) {
  const extension = filePath.split(".").pop()?.toLowerCase();
  if (extension === "js" || extension === "mjs") return "JS";
  if (extension === "ts" || extension === "tsx") return "TS";
  if (extension === "java") return "☕";
  if (extension === "scala") return "≋";
  if (extension === "css") return "CSS";
  if (extension === "html") return "#";
  if (extension === "md") return "M";
  return "";
}

function highlightLine(line, filePath) {
  const fragment = document.createDocumentFragment();
  if (!line) {
    fragment.append(" ");
    return fragment;
  }
  if (isMarkdown(filePath) && line.startsWith("#")) {
    fragment.append(el("span", { className: "syntax-heading" }, line));
    return fragment;
  }

  const pattern = /(\/\/.*|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:async|await|break|case|catch|class|const|continue|default|else|export|extends|false|finally|for|from|function|if|import|instanceof|let|new|null|return|switch|throw|true|try|typeof|undefined|var|while)\b|\b\d+(?:\.\d+)?\b)/g;
  let lastIndex = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index > lastIndex) fragment.append(line.slice(lastIndex, match.index));
    const token = match[0];
    fragment.append(el("span", { className: tokenClass(token) }, token));
    lastIndex = match.index + token.length;
  }
  if (lastIndex < line.length) fragment.append(line.slice(lastIndex));
  return fragment;
}

function isMarkdown(filePath) {
  return filePath.endsWith(".md") || filePath.endsWith(".markdown");
}

function tokenClass(token) {
  if (token.startsWith("//") || token.startsWith("/*")) return "syntax-comment";
  if (token.startsWith("\"") || token.startsWith("'") || token.startsWith("`")) return "syntax-string";
  if (/^\d/.test(token)) return "syntax-number";
  if (["true", "false", "null", "undefined"].includes(token)) return "syntax-literal";
  return "syntax-keyword";
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

async function getJson(url) {
  const response = await fetch(apiUrl(url));
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? response.statusText);
  return payload;
}

async function postJson(url, body) {
  const response = await fetch(apiUrl(url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? response.statusText);
  return payload;
}

function apiUrl(url) {
  if (!url.startsWith("/api/") || !state.repoParam) return url;
  const api = new URL(url, window.location.origin);
  api.searchParams.set("repo", state.repoParam);
  return `${api.pathname}${api.search}`;
}

function el(tagName, props = {}, ...children) {
  const node = document.createElement(tagName);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (key === "className") node.className = value;
    else if (key === "textContent") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === "") continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
