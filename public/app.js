const repoParam = new URLSearchParams(window.location.search).get("repo") ?? "";
const storagePrefix = `inline-chat.${repoParam || "default"}.review`;
const DIFF_AUTO_COLLAPSE_CHANGED_LINE_THRESHOLD = 300;

const state = {
  repoParam,
  repo: null,
  refs: { branches: [], commits: [] },
  diffFiles: [],
  activeFile: null,
  activeCommentId: null,
  fileSearch: "",
  comments: [],
  currentReviewTarget: null,
  showStatus: "open",
  commentsCollapsed: localStorage.getItem(`${storagePrefix}.commentsCollapsed`) === "true",
  review: {
    mode: localStorage.getItem(`${storagePrefix}.mode`) ?? "working",
    base: localStorage.getItem(`${storagePrefix}.base`) ?? "",
    commit: localStorage.getItem(`${storagePrefix}.commit`) ?? "",
    rangeStart: localStorage.getItem(`${storagePrefix}.rangeStart`) ?? "",
  },
  collapsedFolders: new Set(),
  collapsedDiffFiles: new Set(),
  expandedDiffFiles: new Set(),
  reviewedFiles: new Set(),
  expandedFolds: new Set(),
  loadingFolds: new Set(),
  foldErrors: new Map(),
  fileTextCache: new Map(),
  branchSearchToken: 0,
  branchSearchTimer: null,
};

const elements = {
  appShell: document.querySelector("#appShell"),
  workspace: document.querySelector("#workspace"),
  repoLauncher: document.querySelector("#repoLauncher"),
  repoForm: document.querySelector("#repoForm"),
  repoInput: document.querySelector("#repoInput"),
  repoFormError: document.querySelector("#repoFormError"),
  repoMeta: document.querySelector("#repoMeta"),
  refreshButton: document.querySelector("#refreshButton"),
  prevCommentButton: document.querySelector("#prevCommentButton"),
  nextCommentButton: document.querySelector("#nextCommentButton"),
  openOnlyButton: document.querySelector("#openOnlyButton"),
  allCommentsButton: document.querySelector("#allCommentsButton"),
  reviewMode: document.querySelector("#reviewMode"),
  baseRef: document.querySelector("#baseRef"),
  baseResults: document.querySelector("#baseResults"),
  commitRef: document.querySelector("#commitRef"),
  baseControl: document.querySelector("#baseControl"),
  commitControl: document.querySelector("#commitControl"),
  rangeControl: document.querySelector("#rangeControl"),
  rangeStartRef: document.querySelector("#rangeStartRef"),
  rangeEndLabel: document.querySelector("#rangeEndLabel"),
  fileCount: document.querySelector("#fileCount"),
  fileSearch: document.querySelector("#fileSearch"),
  fileSearchMeta: document.querySelector("#fileSearchMeta"),
  fileList: document.querySelector("#fileList"),
  activeFile: document.querySelector("#activeFile"),
  lineCount: document.querySelector("#lineCount"),
  editor: document.querySelector("#editor"),
  commentsList: document.querySelector("#commentsList"),
  commentsPanel: document.querySelector("#commentsPanel"),
  commentsCount: document.querySelector("#commentsCount"),
  toggleCommentsPanel: document.querySelector("#toggleCommentsPanel"),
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
elements.prevCommentButton.addEventListener("click", () => jumpComment("previous"));
elements.nextCommentButton.addEventListener("click", () => jumpComment("next"));
elements.toggleCommentsPanel.addEventListener("click", () => setCommentsCollapsed(!state.commentsCollapsed));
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
elements.rangeStartRef.addEventListener("change", () => {
  state.review.rangeStart = elements.rangeStartRef.value;
  persistReview();
  refresh();
});
elements.fileSearch.addEventListener("input", () => {
  state.fileSearch = elements.fileSearch.value;
  renderFiles();
});
elements.editor.addEventListener("scroll", updateActiveFileFromScroll);

async function refresh(options = {}) {
  const scrollState = options.preserveScroll ? captureScrollState() : null;
  const repo = await getJson("/api/repo");

  state.repo = repo;
  ensureReviewDefaults({ allowMissingBase: true });

  const diff = await getJson(`/api/review-diff?${reviewParams()}`);
  state.diffFiles = diff.files;
  state.currentReviewTarget = diff.review;
  loadReviewedFiles();
  const [currentComments, allComments] = await Promise.all([
    getJson(`/api/comments?${commentParams()}`),
    getJson(`/api/comments?${commentParams({ scope: "all" })}`),
  ]);
  state.comments = annotateComments(currentComments.comments, allComments.comments);
  state.expandedFolds.clear();
  state.loadingFolds.clear();
  state.foldErrors.clear();
  state.fileTextCache.clear();
  if (state.activeFile && !state.diffFiles.some((file) => file.path === state.activeFile)) {
    state.activeFile = null;
  }

  renderRepo();
  renderReviewControls();
  renderFiles();
  renderCommentsPanel();
  setCommentsCollapsed(state.commentsCollapsed);
  renderDiff();
  updateCommentJumpControls();
  if (scrollState) restoreScrollState(scrollState);
  loadReviewRefs();
}

function captureScrollState() {
  return {
    commentsList: elements.commentsList.scrollTop,
    editor: elements.editor.scrollTop,
    fileList: elements.fileList.scrollTop,
  };
}

function restoreScrollState(scrollState) {
  elements.editor.scrollTop = scrollState.editor;
  elements.commentsList.scrollTop = scrollState.commentsList;
  elements.fileList.scrollTop = scrollState.fileList;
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
  if (!["working", "base", "commit", "range"].includes(state.review.mode)) {
    state.review.mode = "working";
  }
  if (!state.refs.commits.some((commit) => commit.sha === state.review.rangeStart)) {
    state.review.rangeStart = state.refs.commits[1]?.sha ?? state.refs.commits[0]?.sha ?? "";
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
  localStorage.setItem(`${storagePrefix}.rangeStart`, state.review.rangeStart);
}

function reviewParams() {
  const params = new URLSearchParams({ mode: state.review.mode });
  if (state.review.mode === "base" && state.review.base) params.set("base", state.review.base);
  if (state.review.mode === "commit" && state.review.commit) params.set("commit", state.review.commit);
  if (state.review.mode === "range" && state.review.rangeStart) {
    params.set("start", state.review.rangeStart);
    params.set("end", "HEAD");
  }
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

function setCommentsCollapsed(collapsed) {
  state.commentsCollapsed = collapsed;
  localStorage.setItem(`${storagePrefix}.commentsCollapsed`, String(collapsed));
  elements.workspace.classList.toggle("comments-collapsed", collapsed);
  elements.commentsPanel.classList.toggle("is-collapsed", collapsed);
  elements.toggleCommentsPanel.textContent = collapsed ? "<<" : ">>";
  elements.toggleCommentsPanel.title = collapsed ? "Show comments" : "Hide comments";
  elements.toggleCommentsPanel.setAttribute("aria-label", collapsed ? "Show comments" : "Hide comments");
  elements.toggleCommentsPanel.setAttribute("aria-expanded", String(!collapsed));
}

function renderRepo() {
  const branch = state.repo.branch ?? "unknown";
  const head = state.repo.head ? `@ ${state.repo.head}` : "";
  const totals = diffTotals();
  elements.repoMeta.replaceChildren(
    el("span", { className: "repo-path", title: state.repo.repoRoot }, state.repo.repoRoot),
    el("span", { className: "branch-badge", title: `Current branch: ${branch}` }, branch),
    head ? el("span", { className: "repo-head" }, head) : undefined,
    el("span", { className: "repo-stats" },
      el("span", { className: "stat-add" }, `+${totals.additions}`),
      el("span", { className: "stat-delete" }, `-${totals.deletions}`),
    ),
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
  elements.rangeControl.hidden = state.review.mode !== "range";
  elements.baseRef.value = state.review.base;
  hideBaseResults();
  const commitOptions = state.refs.commits.map((commit) => el(
    "option",
    { value: commit.sha },
    `${commit.shortSha} ${commit.subject}`,
  ));
  elements.commitRef.replaceChildren(
    ...commitOptions.map((option) => option.cloneNode(true)),
  );
  elements.rangeStartRef.replaceChildren(
    ...state.refs.commits.map((commit) => el(
      "option",
      { value: commit.sha },
      `${commit.shortSha} ${commit.subject}`,
    )),
  );
  elements.commitRef.value = state.review.commit;
  elements.rangeStartRef.value = state.review.rangeStart;
  const headCommit = state.refs.commits[0];
  elements.rangeEndLabel.textContent = headCommit ? `End: HEAD @ ${headCommit.shortSha}` : "End: HEAD";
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
  const visibleFiles = filteredDiffFiles();
  const search = normalizedFileSearch();
  elements.fileCount.textContent = search
    ? `${visibleFiles.length}/${state.diffFiles.length}`
    : String(state.diffFiles.length);
  elements.fileSearchMeta.hidden = !search;
  elements.fileSearchMeta.textContent = search ? `${visibleFiles.length} matched` : "";
  if (state.diffFiles.length === 0) {
    elements.fileList.append(el("div", { className: "muted" }, emptyFilesMessage()));
    return;
  }
  if (visibleFiles.length === 0) {
    elements.fileList.append(el("div", { className: "muted" }, `No files match "${state.fileSearch.trim()}".`));
    return;
  }
  const tree = compactFileTree(buildFileTree(visibleFiles), true);
  for (const child of sortedTreeChildren(tree.children)) {
    elements.fileList.append(renderTreeNode(child, 0));
  }
}

function normalizedFileSearch() {
  return state.fileSearch.trim().toLowerCase();
}

function filteredDiffFiles() {
  const search = normalizedFileSearch();
  if (!search) return state.diffFiles;
  return state.diffFiles.filter((file) => file.path.toLowerCase().includes(search));
}

function emptyFilesMessage() {
  if (state.review.mode === "base") return "No changed files for this base.";
  if (state.review.mode === "commit") return "No files in this commit.";
  if (state.review.mode === "range") return "No files in this commit range.";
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
    const collapsed = !normalizedFileSearch() && state.collapsedFolders.has(node.path);
    const row = el(
      "button",
      {
        className: "tree-row folder-row",
        type: "button",
        style: `--depth:${depth}`,
        title: node.path,
      },
      el("span", { className: "tree-caret" }, collapsed ? ">" : "v"),
      el("span", { className: "tree-name" }, fileSearchLabel(node.displayName ?? node.name)),
    );
    row.addEventListener("click", () => {
      if (collapsed) state.collapsedFolders.delete(node.path);
      else state.collapsedFolders.add(node.path);
      renderFilesPreservingFileListScroll();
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
    el("span", { className: "tree-name" }, fileSearchLabel(node.name)),
    count ? el("strong", { className: "comment-count" }, String(count)) : "",
  );
  button.addEventListener("click", () => scrollToFile(node.path));
  return button;
}

function renderFilesPreservingFileListScroll() {
  const scrollTop = elements.fileList.scrollTop;
  renderFiles();
  elements.fileList.scrollTop = scrollTop;
}

function fileSearchLabel(text) {
  const search = normalizedFileSearch();
  if (!search) return text;
  const matchIndex = text.toLowerCase().indexOf(search);
  if (matchIndex === -1) return text;
  return [
    text.slice(0, matchIndex),
    el("mark", { className: "tree-search-match" }, text.slice(matchIndex, matchIndex + search.length)),
    text.slice(matchIndex + search.length),
  ];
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
  if (state.review.mode === "range") {
    const start = state.refs.commits.find((item) => item.sha === state.review.rangeStart);
    const end = state.refs.commits[0];
    return `Changes from ${start?.shortSha ?? "start"} to ${end ? `HEAD @ ${end.shortSha}` : "HEAD"}`;
  }
  return "Working tree changes";
}

function renderDiffFile(file) {
  const isActive = file.path === state.activeFile;
  const isReviewed = state.reviewedFiles.has(file.path);
  const isCollapsed = shouldCollapseDiffFile(file);
  const card = el("section", {
    className: `diff-file${isActive ? " is-active" : ""}${isCollapsed ? " is-collapsed" : ""}${isReviewed ? " is-reviewed" : ""}`,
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
  const reviewedInput = el("input", {
    type: "checkbox",
    title: isReviewed ? "Mark file as not reviewed" : "Mark file as reviewed",
  });
  reviewedInput.checked = isReviewed;
  reviewedInput.addEventListener("change", (event) => {
    event.stopPropagation();
    setFileReviewed(file.path, reviewedInput.checked);
  });
  const reviewedToggle = el(
    "label",
    { className: `reviewed-toggle${isReviewed ? " is-reviewed" : ""}` },
    reviewedInput,
    "Reviewed",
  );
  reviewedToggle.addEventListener("click", (event) => event.stopPropagation());
  const header = el(
    "div",
    { className: "diff-file-header" },
    collapseButton,
    el("span", { className: "diff-file-path" }, file.path),
    reviewedToggle,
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
  let previousOldLine = 0;
  let previousNewLine = 0;
  for (const hunk of file.hunks) {
    const oldGap = Math.max(0, hunk.oldStart - previousOldLine - 1);
    const newGap = Math.max(0, hunk.newStart - previousNewLine - 1);
    const gap = Math.min(oldGap, newGap);
    if (gap > 0) body.append(renderFoldRow(file, previousOldLine + 1, previousNewLine + 1, gap));
    for (const line of hunk.lines) {
      body.append(renderDiffLine(file, line));
    }
    previousOldLine = hunk.lines.reduce((lineNumber, line) => line.oldLine ?? lineNumber, previousOldLine);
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
  if (state.reviewedFiles.has(file.path)) return true;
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
  renderDiffPreservingEditorScroll();
}

function setFileReviewed(filePath, reviewed) {
  if (reviewed) {
    state.reviewedFiles.add(filePath);
    state.expandedDiffFiles.delete(filePath);
    state.collapsedDiffFiles.add(filePath);
  } else {
    state.reviewedFiles.delete(filePath);
    state.collapsedDiffFiles.delete(filePath);
  }
  persistReviewedFiles();
  renderDiffPreservingEditorScroll();
}

function renderDiffPreservingEditorScroll() {
  const scrollTop = elements.editor.scrollTop;
  renderDiff();
  elements.editor.scrollTop = scrollTop;
}

function loadReviewedFiles() {
  try {
    const paths = JSON.parse(localStorage.getItem(reviewedFilesStorageKey()) ?? "[]");
    state.reviewedFiles = new Set(Array.isArray(paths) ? paths : []);
  } catch {
    state.reviewedFiles = new Set();
  }
}

function persistReviewedFiles() {
  localStorage.setItem(reviewedFilesStorageKey(), JSON.stringify([...state.reviewedFiles].sort()));
}

function reviewedFilesStorageKey() {
  const reviewKey = state.currentReviewTarget?.reviewKey ?? reviewParams();
  return `${storagePrefix}.reviewed.${encodeURIComponent(reviewKey)}`;
}

function renderFoldRow(file, oldStart, newStart, count) {
  const key = foldKey(file.path, oldStart, newStart, count);
  if (state.expandedFolds.has(key)) {
    return renderExpandedFold(file, oldStart, newStart, count, key);
  }

  const label = state.loadingFolds.has(key)
    ? "Loading unmodified lines..."
    : state.foldErrors.get(key) ?? `${count} unmodified ${count === 1 ? "line" : "lines"}`;
  return renderFoldToggle({
    label,
    title: "Expand unmodified lines",
    icon: "v",
    className: state.foldErrors.has(key) ? " has-error" : "",
    onClick: () => expandFold(file.path, key),
  });
}

function renderExpandedFold(file, oldStart, newStart, count, key) {
  const fragment = document.createDocumentFragment();
  fragment.append(renderFoldToggle({
    label: `${count} unmodified ${count === 1 ? "line" : "lines"}`,
    title: "Collapse unmodified lines",
    icon: "^",
    className: " is-expanded",
    onClick: () => {
      state.expandedFolds.delete(key);
      renderDiffPreservingEditorScroll();
    },
  }));
  const lines = state.fileTextCache.get(fileContentCacheKey(file.path)) ?? [];
  for (let index = 0; index < count; index += 1) {
    fragment.append(renderDiffLine(file, {
      type: "context",
      oldLine: oldStart + index,
      newLine: newStart + index,
      content: lines[newStart + index - 1] ?? "",
    }));
  }
  return fragment;
}

function renderFoldToggle({ label, title, icon, className = "", onClick }) {
  const button = el(
    "button",
    {
      className: `diff-fold-row${className}`,
      type: "button",
      title,
      "aria-label": title,
    },
    el("div", { className: "fold-icon" }, icon),
    el("div", { className: "fold-label" }, label),
  );
  button.addEventListener("click", onClick);
  return button;
}

async function expandFold(filePath, key) {
  state.foldErrors.delete(key);
  state.loadingFolds.add(key);
  renderDiffPreservingEditorScroll();
  try {
    await loadFileText(filePath);
    state.expandedFolds.add(key);
  } catch (error) {
    state.foldErrors.set(key, error.message);
  } finally {
    state.loadingFolds.delete(key);
    renderDiffPreservingEditorScroll();
  }
}

async function loadFileText(filePath) {
  const key = fileContentCacheKey(filePath);
  if (state.fileTextCache.has(key)) return;
  const params = new URLSearchParams(reviewParams());
  params.set("path", filePath);
  const payload = await getJson(`/api/file?${params}`);
  const lines = payload.content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  state.fileTextCache.set(key, lines);
}

function fileContentCacheKey(filePath) {
  return `${state.currentReviewTarget?.reviewKey ?? reviewParams()}:${filePath}`;
}

function foldKey(filePath, oldStart, newStart, count) {
  return `${filePath}:${oldStart}:${newStart}:${count}`;
}

function renderDiffLine(file, line) {
  const comments = line.newLine ? commentsForLine(file.path, line.newLine) : [];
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
    title: `Add question or task on line ${line.newLine}`,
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
  setupCommentIntentControls(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const body = data.get("body").trim();
    const intent = data.get("intent") === "task" ? "task" : "question";
    if (!body) return;
    await postJson("/api/comments", buildCommentPayload(file, line, body, intent));
    await refresh();
    document.querySelector(`#${cssEscape(lineAnchor(file.path, line.newLine))}`)?.scrollIntoView({ block: "center" });
  });
  form.querySelector('[data-action="cancel"]').addEventListener("click", () => renderDiff());
  container.prepend(form);
  form.querySelector("textarea").focus();
}

function setupCommentIntentControls(form) {
  const textarea = form.querySelector("textarea");
  const submitButton = form.querySelector('button[type="submit"]');
  const sync = () => {
    const intent = new FormData(form).get("intent") === "task" ? "task" : "question";
    textarea.placeholder = intent === "task" ? "Tell Codex what to change" : "Ask Codex to explain this code";
    submitButton.textContent = intent === "task" ? "Add task" : "Add question";
  };
  for (const input of form.querySelectorAll('input[name="intent"]')) {
    input.addEventListener("change", sync);
  }
  sync();
}

function buildCommentPayload(file, line, body, intent) {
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
    intent,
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
  const sameLineContainingSelection = lines.find((line) =>
    line.newLine === comment.startLine
    && line.content.includes(comment.selectedText)
  );
  if (sameLineContainingSelection) return { lineNumber: sameLineContainingSelection.newLine };
  const fuzzy = lines.find((line) => line.content === comment.selectedText);
  return fuzzy ? { lineNumber: fuzzy.newLine } : null;
}

function renderCommentsPanel() {
  elements.commentsList.replaceChildren();
  elements.commentsCount.textContent = String(state.comments.length);
  updateCommentJumpControls();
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
    className: `comment-card${comment.status === "resolved" ? " is-resolved" : ""}${comment.outdated ? " is-outdated" : ""}${comment.outOfScope ? " is-out-of-scope" : ""}${comment.id === state.activeCommentId ? " is-active-comment" : ""}`,
    "data-comment-id": comment.id,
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
        el("span", { className: `comment-intent ${comment.intent === "task" ? "task" : "question"}` }, comment.intent === "task" ? "task" : "question"),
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

  if (!options.compact) {
    const actions = el("div", { className: "comment-actions" });
    if (comment.status !== "resolved") {
      const resolveButton = el("button", { type: "button", "data-action": "resolve" }, "Resolve");
      resolveButton.addEventListener("click", async () => {
        await postJson(`/api/comments/${encodeURIComponent(comment.id)}/resolve`, {});
        await refresh({ preserveScroll: true });
      });
      actions.append(resolveButton);
    }
    const deleteButton = el("button", { type: "button", className: "danger-button", "data-action": "delete" }, "Delete");
    deleteButton.addEventListener("click", async () => {
      const confirmed = window.confirm("Delete this comment thread?");
      if (!confirmed) return;
      await deleteJson(`/api/comments/${encodeURIComponent(comment.id)}`);
      await refresh({ preserveScroll: true });
    });
    actions.append(deleteButton);
    card.append(actions);
  }
  return card;
}

function navigableComments() {
  const fileIndex = new Map(state.diffFiles.map((file, index) => [file.path, index]));
  return state.comments
    .filter((comment) =>
      !comment.outOfScope
      && !comment.outdated
      && reviewTargetMatches(comment.reviewTarget)
      && fileIndex.has(comment.filePath)
      && Number.isFinite(comment.currentStartLine ?? comment.startLine)
    )
    .map((comment) => ({
      ...comment,
      jumpLine: comment.currentStartLine ?? comment.startLine,
      sortFileIndex: fileIndex.get(comment.filePath),
    }))
    .sort((a, b) =>
      a.sortFileIndex - b.sortFileIndex
      || a.jumpLine - b.jumpLine
      || a.id.localeCompare(b.id)
    );
}

function updateCommentJumpControls() {
  const comments = navigableComments();
  const count = comments.length;
  if (state.activeCommentId && !comments.some((comment) => comment.id === state.activeCommentId)) {
    state.activeCommentId = null;
  }
  elements.prevCommentButton.disabled = count === 0;
  elements.nextCommentButton.disabled = count === 0;
  elements.prevCommentButton.title = count ? `Previous comment (${count} available)` : "No comments to jump to";
  elements.nextCommentButton.title = count ? `Next comment (${count} available)` : "No comments to jump to";
}

function jumpComment(direction) {
  const comments = navigableComments();
  if (comments.length === 0) return;
  let index = comments.findIndex((comment) => comment.id === state.activeCommentId);
  if (index === -1) index = nearestCommentIndex(comments, direction);
  else index = direction === "next" ? index + 1 : index - 1;
  if (index < 0) index = comments.length - 1;
  if (index >= comments.length) index = 0;
  const comment = comments[index];
  state.activeCommentId = comment.id;
  scrollToLine(comment.filePath, comment.jumpLine);
  renderCommentsPanel();
}

function nearestCommentIndex(comments, direction) {
  const visible = comments
    .map((comment, index) => ({
      index,
      row: document.querySelector(`#${cssEscape(lineAnchor(comment.filePath, comment.jumpLine))}`),
    }))
    .filter((item) => item.row);
  if (visible.length === 0) return direction === "next" ? 0 : comments.length - 1;
  const editorTop = elements.editor.getBoundingClientRect().top;
  const threshold = editorTop + 96;
  if (direction === "next") {
    return visible.find((item) => item.row.getBoundingClientRect().top > threshold)?.index ?? 0;
  }
  return visible.findLast((item) => item.row.getBoundingClientRect().top < threshold)?.index ?? comments.length - 1;
}

function renderMessage(message) {
  const body = el("div", {
    className: `message-body${message.author === "codex" ? " is-structured" : ""}`,
  });
  if (message.author === "codex") {
    body.append(renderStructuredText(message.body));
  } else {
    body.textContent = message.body;
  }
  return el("div", { className: `message ${message.author}` },
    el("img", {
      className: "message-avatar",
      src: message.author === "codex" ? "/avatar-codex.png" : "/avatar-user.png",
      alt: "",
      "aria-hidden": "true",
    }),
    el("div", { className: "message-content" },
      el("div", { className: "message-meta" }, `${message.author} · ${formatDate(message.createdAt)}`),
      body,
    ),
  );
}

function renderStructuredText(text) {
  const container = el("div", { className: "structured-message" });
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let paragraphLines = [];
  let currentList = null;
  let codeFence = null;

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    appendStructuredParagraph(container, paragraphLines.join(" ").trim());
    paragraphLines = [];
  };
  const flushList = () => {
    currentList = null;
  };
  const appendListItem = (type, content) => {
    if (!currentList || currentList.tagName.toLowerCase() !== type) {
      currentList = el(type, { className: "structured-list" });
      container.append(currentList);
    }
    currentList.append(el("li", {}, renderInlineText(content)));
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^```(\S*)?\s*$/);
    if (fenceMatch && !codeFence) {
      flushParagraph();
      flushList();
      codeFence = { language: fenceMatch[1] ?? "", lines: [] };
      continue;
    }
    if (fenceMatch && codeFence) {
      container.append(renderCodeBlock(codeFence.lines.join("\n"), codeFence.language));
      codeFence = null;
      continue;
    }
    if (codeFence) {
      codeFence.lines.push(line);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    const ordered = line.match(/^\s*\d+[.)、]\s+(.+)$/);
    if (ordered) {
      flushParagraph();
      appendListItem("ol", ordered[1]);
      continue;
    }
    const unordered = line.match(/^\s*[-*]\s+(.+)$/);
    if (unordered) {
      flushParagraph();
      appendListItem("ul", unordered[1]);
      continue;
    }

    flushList();
    paragraphLines.push(line.trim());
  }

  if (codeFence) {
    container.append(renderCodeBlock(codeFence.lines.join("\n"), codeFence.language));
  }
  flushParagraph();
  return container;
}

function appendStructuredParagraph(container, text) {
  const inlineOrderedList = splitInlineOrderedList(text);
  if (!inlineOrderedList) {
    container.append(el("p", {}, renderInlineText(text)));
    return;
  }
  if (inlineOrderedList.lead) {
    container.append(el("p", {}, renderInlineText(inlineOrderedList.lead)));
  }
  const list = el("ol", { className: "structured-list" });
  for (const item of inlineOrderedList.items) {
    list.append(el("li", {}, renderInlineText(item)));
  }
  container.append(list);
}

function splitInlineOrderedList(text) {
  const markers = [...text.matchAll(/(?:^|[：:；;]\s*)(\d+)[.)、]\s+/g)];
  if (markers.length < 2 || markers[0][1] !== "1") return null;

  const firstNumberOffset = markers[0][0].search(/\d/);
  const lead = text.slice(0, markers[0].index + firstNumberOffset).trim();
  const items = markers.map((marker, index) => {
    const start = marker.index + marker[0].length;
    const end = markers[index + 1]?.index ?? text.length;
    return text.slice(start, end).replace(/[；;]\s*$/, "").trim();
  }).filter(Boolean);
  return items.length >= 2 ? { lead, items } : null;
}

function renderInlineText(text) {
  const fragment = document.createDocumentFragment();
  const pattern = /`([^`]+)`/g;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) fragment.append(text.slice(lastIndex, match.index));
    fragment.append(el("code", {}, match[1]));
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) fragment.append(text.slice(lastIndex));
  return fragment;
}

function renderCodeBlock(code, language) {
  return el("pre", { className: "structured-code", "data-language": language || undefined },
    el("code", {}, code),
  );
}

function renderReplyForm(comment) {
  const form = el("form", { className: "reply-form" },
    el("textarea", { name: "body", rows: "2", placeholder: "Reply as user" }),
    el("div", { className: "form-actions" }, el("button", { type: "submit" }, "Reply")),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = new FormData(form).get("body").trim();
    if (!body) return;
    await postJson(`/api/comments/${encodeURIComponent(comment.id)}/reply`, { body, author: "user" });
    await refresh({ preserveScroll: true });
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
  if (target.mode === "range") return target.start === state.review.rangeStart;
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
  revealFileInTree(filePath);
  renderDiff();
  document.querySelector(`#${cssEscape(fileAnchor(filePath))}`)?.scrollIntoView({ block: "start" });
  updateActiveFileSelection({ scrollIntoView: true });
}

function revealFileInTree(filePath) {
  let changed = false;
  if (!normalizedFileSearch()) {
    const parts = filePath.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const folderPath = parts.slice(0, index).join("/");
      if (state.collapsedFolders.delete(folderPath)) changed = true;
    }
  }
  if (changed) renderFiles();
}

function updateActiveFileSelection(options = {}) {
  let activeButton = null;
  for (const button of document.querySelectorAll(".file-row")) {
    const isActive = button.dataset.filePath === state.activeFile;
    button.classList.toggle("is-active", isActive);
    if (isActive) activeButton = button;
  }
  if (options.scrollIntoView && activeButton) {
    activeButton.scrollIntoView({ block: "nearest" });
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

async function deleteJson(url) {
  const response = await fetch(apiUrl(url), {
    method: "DELETE",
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
