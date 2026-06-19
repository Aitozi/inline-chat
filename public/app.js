const pageParams = new URLSearchParams(window.location.search);
const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
const appMode = pageParams.get("tool") === "paper" || pathname === "/paper" || pathname === "/paper.html"
  ? "paper"
  : "review";
const appName = appMode === "paper" ? "inline-paper" : "inline-chat";
const repoParam = pageParams.get("repo") ?? "";
const sessionParam = pageParams.get("session") ?? "";
const storagePrefix = `${appName}.${repoParam || "default"}.review`;
const DIFF_AUTO_COLLAPSE_CHANGED_LINE_THRESHOLD = 300;
const MESSAGE_COLLAPSE_CHAR_THRESHOLD = 420;
const MESSAGE_COLLAPSE_LINE_THRESHOLD = 8;
const CODEX_REPLY_POLL_INTERVAL_MS = 5000;
const CODEX_REPLY_POLL_WINDOW_MS = 120000;
let pdfJsBrowserModule = null;
let activeFileScrollFrame = null;

const state = {
  appMode,
  repoParam,
  sessionParam,
  repo: null,
  currentSession: null,
  sessions: [],
  refs: { branches: [], commits: [] },
  diffFiles: [],
  activeFile: null,
  activeCommentId: null,
  fileSearch: "",
  codeFind: {
    open: false,
    query: "",
    matches: [],
    activeIndex: -1,
  },
  comments: [],
  currentReviewTarget: null,
  reviewCommits: { current: null, base: null },
  showStatus: "open",
  commentsCollapsed: localStorage.getItem(`${storagePrefix}.commentsCollapsed`) === "true",
  review: {
    mode: localStorage.getItem(`${storagePrefix}.mode`) ?? "working",
    base: localStorage.getItem(`${storagePrefix}.base`) ?? "",
    commit: localStorage.getItem(`${storagePrefix}.commit`) ?? "",
  },
  collapsedFolders: new Set(),
  collapsedDiffFiles: new Set(),
  expandedDiffFiles: new Set(),
  reviewedFiles: new Set(),
  expandedFolds: new Set(),
  expandedMessages: new Set(),
  loadingFolds: new Set(),
  foldErrors: new Map(),
  fileTextCache: new Map(),
  branchSearchToken: 0,
  branchSearchTimer: null,
  paperImporting: false,
  pdfRenderToken: 0,
  codexReplyPollTimer: null,
  codexReplyPollDeadline: 0,
};

const elements = {
  appShell: document.querySelector("#appShell"),
  workspace: document.querySelector("#workspace"),
  repoLauncher: document.querySelector("#repoLauncher"),
  repoForm: document.querySelector("#repoForm"),
  repoInput: document.querySelector("#repoInput"),
  browseRepoButton: document.querySelector("#browseRepoButton"),
  repoFormError: document.querySelector("#repoFormError"),
  repoSummary: document.querySelector("#repoSummary"),
  repoSummaryPath: document.querySelector("#repoSummaryPath"),
  changeRepoButton: document.querySelector("#changeRepoButton"),
  modeSwitchLink: document.querySelector("#modeSwitchLink"),
  sessionPicker: document.querySelector("#sessionPicker"),
  sessionList: document.querySelector("#sessionList"),
  paperImportForm: document.querySelector("#paperImportForm"),
  paperFileInput: document.querySelector("#paperFileInput"),
  paperExtractImagesInput: document.querySelector("#paperExtractImagesInput"),
  importPaperButton: document.querySelector("#importPaperButton"),
  paperImportStatus: document.querySelector("#paperImportStatus"),
  newSessionButton: document.querySelector("#newSessionButton"),
  newSessionControls: document.querySelector("#newSessionControls"),
  createSessionButton: document.querySelector("#createSessionButton"),
  cancelNewSessionButton: document.querySelector("#cancelNewSessionButton"),
  newSessionMode: document.querySelector("#newSessionMode"),
  newSessionBaseRef: document.querySelector("#newSessionBaseRef"),
  newSessionBaseControl: document.querySelector("#newSessionBaseControl"),
  newSessionCommitRef: document.querySelector("#newSessionCommitRef"),
  newSessionCommitControl: document.querySelector("#newSessionCommitControl"),
  repoMeta: document.querySelector("#repoMeta"),
  refreshButton: document.querySelector("#refreshButton"),
  sessionsButton: document.querySelector("#sessionsButton"),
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
  fileCount: document.querySelector("#fileCount"),
  fileSearch: document.querySelector("#fileSearch"),
  fileSearchMeta: document.querySelector("#fileSearchMeta"),
  fileList: document.querySelector("#fileList"),
  activeFile: document.querySelector("#activeFile"),
  lineCount: document.querySelector("#lineCount"),
  findCodeButton: document.querySelector("#findCodeButton"),
  codeFindBar: document.querySelector("#codeFindBar"),
  codeFindInput: document.querySelector("#codeFindInput"),
  codeFindCount: document.querySelector("#codeFindCount"),
  codeFindPrevButton: document.querySelector("#codeFindPrevButton"),
  codeFindNextButton: document.querySelector("#codeFindNextButton"),
  codeFindCloseButton: document.querySelector("#codeFindCloseButton"),
  editor: document.querySelector("#editor"),
  commentsList: document.querySelector("#commentsList"),
  commentsPanel: document.querySelector("#commentsPanel"),
  commentsCount: document.querySelector("#commentsCount"),
  toggleCommentsPanel: document.querySelector("#toggleCommentsPanel"),
  commentFormTemplate: document.querySelector("#commentFormTemplate"),
};

renderAppModeChrome();
renderDesktopChrome();

if (!state.repoParam) {
  showRepoLauncher();
} else if (!state.sessionParam) {
  await showSessionPicker();
} else {
  await startReview();
}

function showRepoLauncher() {
  elements.appShell.hidden = true;
  elements.repoLauncher.hidden = false;
  elements.repoForm.hidden = false;
  elements.repoSummary.hidden = true;
  elements.sessionPicker.hidden = true;
  elements.repoInput.value = localStorage.getItem(`${appName}.lastRepo`) ?? localStorage.getItem("inline-chat.lastRepo") ?? "";
  elements.repoInput.focus();
}

async function showSessionPicker() {
  elements.appShell.hidden = true;
  elements.repoLauncher.hidden = false;
  elements.repoForm.hidden = true;
  elements.repoSummary.hidden = false;
  elements.sessionPicker.hidden = false;
  elements.paperImportForm.hidden = state.appMode !== "paper";
  elements.repoInput.value = state.repoParam;
  elements.repoSummaryPath.textContent = state.repoParam;
  elements.repoSummaryPath.title = state.repoParam;
  localStorage.setItem(`${appName}.lastRepo`, state.repoParam);
  setNewSessionControlsExpanded(false);
  renderNewSessionControls();
  await loadSessions();
}

async function startReview() {
  elements.repoLauncher.hidden = true;
  elements.appShell.hidden = false;
  if (state.sessionParam) {
    const payload = await getJson(`/api/sessions/${encodeURIComponent(state.sessionParam)}`);
    if (redirectToSessionMode(payload.session)) return;
    state.currentSession = payload.session;
    state.review = reviewStateFromTarget(payload.session.reviewTarget);
  }
  await refresh({ triggerCodex: true });
}

function redirectToSessionMode(session) {
  const expectedMode = session.reviewTarget?.mode === "paper" ? "paper" : "review";
  if (expectedMode === state.appMode) return false;
  const url = new URL(window.location.href);
  url.pathname = expectedMode === "paper" ? "/paper" : "/";
  window.location.replace(url.toString());
  return true;
}

function renderAppModeChrome() {
  document.body.dataset.appMode = state.appMode;
  document.title = appName;
  for (const label of document.querySelectorAll(".brand-title span")) {
    label.textContent = appName;
  }
  const launcherCopy = document.querySelector(".launcher-header p");
  if (launcherCopy) {
    launcherCopy.textContent = state.appMode === "paper"
      ? "Open a local repository for paper reading sessions."
      : "Open a local git repository for code review.";
  }
  const sessionTitle = document.querySelector(".session-picker-header h2");
  if (sessionTitle) {
    sessionTitle.textContent = state.appMode === "paper" ? "Paper sessions" : "Review sessions";
  }
  if (elements.modeSwitchLink) {
    const targetMode = state.appMode === "paper" ? "review" : "paper";
    const url = new URL(window.location.href);
    url.pathname = targetMode === "paper" ? "/paper" : "/";
    url.searchParams.delete("session");
    url.searchParams.delete("tool");
    elements.modeSwitchLink.href = url.toString();
    elements.modeSwitchLink.textContent = targetMode === "paper" ? "Open paper reader" : "Open code review";
  }
}

function renderDesktopChrome() {
  if (!window.inlineChatDesktop) return;
  elements.browseRepoButton.hidden = false;
  window.inlineChatDesktop.onOpenRepository(() => {
    chooseRepositoryDirectory();
  });
  window.inlineChatDesktop.onFindCode?.(() => {
    openCodeFind();
  });
}

function entryPath() {
  return state.appMode === "paper" ? "/paper" : "/";
}

async function openRepository(repoPath) {
  const normalizedPath = repoPath.trim();
  if (!normalizedPath) {
    showRepoError("Enter a repository directory.");
    return;
  }
  elements.repoFormError.hidden = true;
  try {
    const payload = await getJson(`/api/resolve-repo?repo=${encodeURIComponent(normalizedPath)}`);
    localStorage.setItem(`${appName}.lastRepo`, payload.repoRoot);
    const url = new URL(window.location.href);
    url.pathname = entryPath();
    url.searchParams.set("repo", payload.repoRoot);
    window.location.href = url.toString();
  } catch (error) {
    showRepoError(error.message);
  }
}

async function chooseRepositoryDirectory() {
  if (!window.inlineChatDesktop) return;
  elements.browseRepoButton.disabled = true;
  try {
    const repoPath = await window.inlineChatDesktop.chooseRepository();
    if (!repoPath) return;
    elements.repoInput.value = repoPath;
    await openRepository(repoPath);
  } finally {
    elements.browseRepoButton.disabled = false;
  }
}

elements.repoForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await openRepository(elements.repoInput.value);
});

elements.browseRepoButton.addEventListener("click", () => {
  chooseRepositoryDirectory();
});

async function loadSessions() {
  elements.sessionList.replaceChildren(el("div", { className: "muted" }, "Loading sessions..."));
  try {
    const [repo, refs, payload] = await Promise.all([
      getJson("/api/repo"),
      getJson("/api/review-refs"),
      getJson("/api/sessions"),
    ]);
    state.repo = repo;
    state.refs = refs;
    state.sessions = payload.sessions;
    ensureReviewDefaults();
    renderNewSessionControls();
    renderSessionPicker();
  } catch (error) {
    elements.sessionList.replaceChildren(el("div", { className: "repo-form-error" }, error.message));
  }
}

function renderSessionPicker() {
  elements.sessionList.replaceChildren();
  const sessions = visibleSessions();
  if (sessions.length === 0) {
    elements.sessionList.append(el("div", { className: "session-empty" }, state.appMode === "paper"
      ? "No paper sessions yet. Import a PDF to start."
      : "No review sessions yet."));
    return;
  }
  for (const session of sessions) {
    elements.sessionList.append(renderSessionCard(session));
  }
}

function visibleSessions() {
  return state.sessions.filter((session) => {
    const isPaper = session.reviewTarget?.mode === "paper";
    return state.appMode === "paper" ? isPaper : !isPaper;
  });
}

function renderNewSessionControls() {
  const mode = elements.newSessionMode.value || state.review.mode;
  elements.newSessionMode.value = mode;
  elements.newSessionBaseControl.hidden = mode !== "base";
  elements.newSessionCommitControl.hidden = mode !== "commit";
  elements.newSessionBaseRef.value = elements.newSessionBaseRef.value || state.review.base;
  const commits = state.refs.commits ?? [];
  const commitOptions = commits.map((commit) => el(
    "option",
    { value: commit.sha },
    `${commit.shortSha} ${commit.subject}`,
  ));
  elements.newSessionCommitRef.replaceChildren(...commitOptions.map((option) => option.cloneNode(true)));
  elements.newSessionCommitRef.value = elements.newSessionCommitRef.value || state.review.commit;
}

function setNewSessionControlsExpanded(expanded) {
  if (state.appMode === "paper") {
    elements.newSessionControls.hidden = true;
    elements.newSessionButton.hidden = true;
    return;
  }
  elements.newSessionControls.hidden = !expanded;
  elements.newSessionButton.hidden = expanded;
  if (expanded) renderNewSessionControls();
}

function newSessionReviewTarget() {
  const mode = elements.newSessionMode.value;
  if (mode === "base") {
    return { mode, base: elements.newSessionBaseRef.value.trim() };
  }
  if (mode === "commit") {
    return { mode, commit: elements.newSessionCommitRef.value };
  }
  return { mode: "working" };
}

function renderSessionCard(session) {
  const target = session.reviewTarget;
  const card = el("article", { className: "session-card" });
  const continueButton = el("button", { type: "button", className: "primary" }, "Continue");
  continueButton.addEventListener("click", () => openSession(session.id));
  const deleteButton = el("button", { type: "button", className: "danger ghost" }, "Delete");
  deleteButton.addEventListener("click", () => deleteSession(session));
  const displayTitle = session.reviewSummaryTitle || session.title;
  const details = [
    el("h3", { title: displayTitle }, displayTitle),
    el("p", { className: "session-meta" }, `${formatReviewTarget(target)} · ${formatDate(session.updatedAt)}`),
  ];
  const baseCommitLine = formatBaseCommitSummary(session);
  if (baseCommitLine) details.push(el("p", { className: "session-meta" }, baseCommitLine));
  details.push(el("p", { className: "session-counts" }, `${session.comments?.open ?? 0} open / ${session.comments?.total ?? 0} total comments`));
  card.append(
    el("div", { className: "session-card-main" }, ...details),
    el("div", { className: "session-card-actions" }, continueButton, deleteButton),
  );
  return card;
}

async function deleteSession(session) {
  const confirmed = window.confirm(`Delete review session "${session.reviewSummaryTitle || session.title}" from history?`);
  if (!confirmed) return;
  await deleteJson(`/api/sessions/${encodeURIComponent(session.id)}`);
  state.sessions = state.sessions.filter((item) => item.id !== session.id);
  renderSessionPicker();
}

function openSession(sessionId) {
  const url = new URL(window.location.href);
  url.pathname = entryPath();
  url.searchParams.set("repo", state.repoParam);
  url.searchParams.set("session", sessionId);
  window.location.href = url.toString();
}

function reviewStateFromTarget(target) {
  return {
    mode: target.mode ?? "working",
    base: target.base ?? "",
    commit: target.commitSha ?? target.commit ?? "",
    paperId: target.paperId ?? "",
  };
}

function formatReviewTarget(target) {
  if (target.mode === "paper") return `Paper ${target.title || shortSha(target.paperId)}`;
  if (target.mode === "base") {
    const baseCommit = target.baseCommit ? ` (base ${shortSha(target.baseCommit)})` : "";
    return `Against ${target.base || "base"}${baseCommit}`;
  }
  if (target.mode === "commit") return `Commit ${shortSha(target.commitSha || target.commit)}`;
  return `Working tree on ${target.branch || "HEAD"}`;
}

function formatBaseCommitSummary(session) {
  if (session.reviewTarget?.mode === "paper") {
    const parts = [];
    if (session.summary?.pageCount) parts.push(`${session.summary.pageCount} pages`);
    if (session.summary?.imageCount) parts.push(`${session.summary.imageCount} images`);
    return parts.join(" · ");
  }
  if (session.reviewTarget?.mode !== "base" || !session.baseCommitSummary?.subject) return "";
  return `Base commit: ${session.baseCommitSummary.shortSha} ${session.baseCommitSummary.subject}`;
}

function shortSha(value) {
  return value ? String(value).slice(0, 8) : "unknown";
}

elements.newSessionButton.addEventListener("click", async () => {
  setNewSessionControlsExpanded(true);
});
elements.paperImportForm.addEventListener("submit", importPaperPdf);
elements.paperFileInput.addEventListener("change", () => {
  const file = elements.paperFileInput.files?.[0];
  if (file) setPaperImportStatus(`Selected ${file.name}`);
  else clearPaperImportStatus();
});
elements.cancelNewSessionButton.addEventListener("click", () => {
  setNewSessionControlsExpanded(false);
});
elements.newSessionMode.addEventListener("change", renderNewSessionControls);
elements.createSessionButton.addEventListener("click", async () => {
  const payload = await postJson("/api/sessions", newSessionPayload());
  openSession(payload.session.id);
});
elements.sessionsButton.addEventListener("click", () => {
  const url = new URL(window.location.href);
  url.pathname = entryPath();
  url.searchParams.delete("session");
  window.location.href = url.toString();
});
elements.changeRepoButton.addEventListener("click", () => {
  const url = new URL(window.location.href);
  url.pathname = entryPath();
  url.searchParams.delete("repo");
  url.searchParams.delete("session");
  window.location.href = url.toString();
});

function showRepoError(message) {
  elements.repoFormError.textContent = message;
  elements.repoFormError.hidden = false;
}

async function importPaperPdf(event) {
  event.preventDefault();
  if (state.paperImporting) return;
  const file = elements.paperFileInput.files?.[0];
  if (!file) {
    setPaperImportStatus("Choose a PDF first.", true);
    return;
  }
  if (file.type && file.type !== "application/pdf") {
    setPaperImportStatus("The selected file is not a PDF.", true);
    return;
  }

  state.paperImporting = true;
  elements.importPaperButton.disabled = true;
  elements.importPaperButton.textContent = "Parsing...";
  elements.paperImportForm.setAttribute("aria-busy", "true");
  setPaperImportStatus(`Reading ${file.name}...`);
  try {
    const dataBase64 = await fileToBase64(file);
    const extractImages = elements.paperExtractImagesInput.checked;
    setPaperImportStatus(extractImages
      ? `Parsing ${file.name} and extracting images. This can take a while for image-heavy PDFs...`
      : `Parsing ${file.name} into Markdown...`);
    const payload = await postJson("/api/papers/import", {
      fileName: file.name,
      dataBase64,
      extractImages,
    });
    setPaperImportStatus(`Imported ${payload.paper.pageCount} pages.`);
    openSession(payload.session.id);
  } catch (error) {
    setPaperImportStatus(error.message, true);
  } finally {
    state.paperImporting = false;
    elements.importPaperButton.disabled = false;
    elements.importPaperButton.textContent = "Import";
    elements.paperImportForm.removeAttribute("aria-busy");
  }
}

function setPaperImportStatus(message, isError = false) {
  elements.paperImportStatus.hidden = false;
  elements.paperImportStatus.textContent = message;
  elements.paperImportStatus.classList.toggle("is-error", isError);
}

function clearPaperImportStatus() {
  elements.paperImportStatus.hidden = true;
  elements.paperImportStatus.textContent = "";
  elements.paperImportStatus.classList.remove("is-error");
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

elements.refreshButton.addEventListener("click", () => refresh({ triggerCodex: true }));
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
elements.fileSearch.addEventListener("input", () => {
  state.fileSearch = elements.fileSearch.value;
  renderFiles();
});
elements.editor.addEventListener("scroll", scheduleActiveFileFromScroll, { passive: true });
elements.codeFindInput.addEventListener("input", updateCodeFindQuery);
elements.codeFindInput.addEventListener("keydown", handleCodeFindInputKeydown);
elements.codeFindPrevButton.addEventListener("click", () => jumpCodeFindMatch(-1));
elements.codeFindNextButton.addEventListener("click", () => jumpCodeFindMatch(1));
elements.codeFindCloseButton.addEventListener("click", closeCodeFind);
elements.findCodeButton.addEventListener("click", openCodeFind);
document.addEventListener("keydown", handleCodeFindShortcut);

async function refresh(options = {}) {
  const scrollState = options.preserveScroll ? captureScrollState() : null;
  const repo = await getJson("/api/repo");

  state.repo = repo;
  ensureReviewDefaults({ allowMissingBase: true });

  const diff = await getJson(`/api/review-diff?${reviewRequestParams()}`);
  state.diffFiles = diff.files;
  state.currentReviewTarget = diff.review;
  state.reviewCommits = diff.commits ?? { current: null, base: null };
  loadReviewedFiles();
  await loadCurrentComments();
  const notifyPendingResult = options.triggerCodex ? await notifyPendingCodexComments() : null;
  if (notifyPendingResult?.notified?.length) {
    await loadCurrentComments();
  }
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
  if (notifyPendingResult?.notified?.some((item) => item.codexNotification?.ok)) {
    scheduleCodexReplyPoll({ restart: true });
  }
  syncCodexReplyPolling();
}

async function loadCurrentComments() {
  const [currentComments, allComments] = await Promise.all([
    getJson(`/api/comments?${commentParams()}`),
    getJson(`/api/comments?${commentParams({ scope: "all" })}`),
  ]);
  state.comments = annotateComments(currentComments.comments, allComments.comments);
}

async function refreshCommentsOnly(options = {}) {
  const scrollState = options.preserveScroll ? captureScrollState() : null;
  await loadCurrentComments();
  renderVisibleInlineComments();
  renderCommentsPanel();
  updateCommentJumpControls();
  if (scrollState) restoreScrollState(scrollState);
  syncCodexReplyPolling();
}

async function notifyPendingCodexComments() {
  if (!state.currentSession?.id) {
    return null;
  }
  return postJson("/api/comments/notify-pending", {
    sessionId: state.currentSession.id,
  });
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

function handleCodeFindShortcut(event) {
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && !event.altKey && key === "f") {
    event.preventDefault();
    openCodeFind();
    return;
  }
  if (event.key === "Escape" && state.codeFind.open && document.activeElement === elements.codeFindInput) {
    event.preventDefault();
    closeCodeFind();
  }
}

function handleCodeFindInputKeydown(event) {
  if (event.key === "Enter") {
    event.preventDefault();
    jumpCodeFindMatch(event.shiftKey ? -1 : 1);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeCodeFind();
  }
}

function openCodeFind() {
  state.codeFind.open = true;
  renderCodeFindBar();
  requestAnimationFrame(() => {
    elements.codeFindInput.focus();
    elements.codeFindInput.select();
  });
}

function closeCodeFind() {
  state.codeFind.open = false;
  state.codeFind.query = "";
  state.codeFind.matches = [];
  state.codeFind.activeIndex = -1;
  elements.codeFindInput.value = "";
  renderDiffPreservingEditorScroll();
}

function updateCodeFindQuery() {
  state.codeFind.query = elements.codeFindInput.value;
  state.codeFind.activeIndex = 0;
  syncCodeFindMatches();
  renderDiffPreservingEditorScroll();
  scrollActiveCodeFindMatch();
}

function jumpCodeFindMatch(direction) {
  if (!state.codeFind.matches.length) return;
  state.codeFind.activeIndex = (state.codeFind.activeIndex + direction + state.codeFind.matches.length) % state.codeFind.matches.length;
  renderDiffPreservingEditorScroll();
  scrollActiveCodeFindMatch();
}

function renderCodeFindBar() {
  elements.codeFindBar.hidden = !state.codeFind.open;
  if (!state.codeFind.open) return;
  if (document.activeElement !== elements.codeFindInput) {
    elements.codeFindInput.value = state.codeFind.query;
  }
  const total = state.codeFind.matches.length;
  elements.codeFindCount.textContent = total ? `${state.codeFind.activeIndex + 1}/${total}` : "0/0";
  elements.codeFindPrevButton.disabled = total === 0;
  elements.codeFindNextButton.disabled = total === 0;
}

function syncCodeFindMatches() {
  const previous = state.codeFind.matches[state.codeFind.activeIndex] ?? null;
  const query = normalizedCodeFindQuery();
  state.codeFind.matches = query ? collectCodeFindMatches(query) : [];
  if (!state.codeFind.matches.length) {
    state.codeFind.activeIndex = -1;
    return;
  }
  const previousIndex = previous
    ? state.codeFind.matches.findIndex((match) => match.key === previous.key && match.start === previous.start)
    : -1;
  if (previousIndex >= 0) {
    state.codeFind.activeIndex = previousIndex;
  } else if (state.codeFind.activeIndex < 0 || state.codeFind.activeIndex >= state.codeFind.matches.length) {
    state.codeFind.activeIndex = 0;
  }
}

function collectCodeFindMatches(query) {
  const matches = [];
  for (const line of visibleCodeFindLines()) {
    const lowerText = line.text.toLowerCase();
    let start = lowerText.indexOf(query);
    while (start !== -1) {
      matches.push({ key: line.key, filePath: line.filePath, start, end: start + query.length });
      start = lowerText.indexOf(query, start + Math.max(query.length, 1));
    }
  }
  return matches;
}

function visibleCodeFindLines() {
  const lines = [];
  for (const file of state.diffFiles) {
    let searchLineIndex = 0;
    if (file.kind !== "paper" && shouldCollapseDiffFile(file)) continue;
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        lines.push({
          key: codeFindLineKey(file.path, searchLineIndex),
          filePath: file.path,
          text: file.kind === "paper" ? paperSearchText(line.content) : line.content,
        });
        searchLineIndex += 1;
      }
    }
  }
  return lines;
}

function normalizedCodeFindQuery() {
  return state.codeFind.query.trim().toLowerCase();
}

function activeCodeFindMatch() {
  return state.codeFind.matches[state.codeFind.activeIndex] ?? null;
}

function scrollActiveCodeFindMatch() {
  const match = activeCodeFindMatch();
  if (!match) return;
  state.activeFile = match.filePath;
  updateActiveFileSelection({ scrollIntoView: true });
  const row = elements.editor.querySelector(`[data-code-find-key="${cssEscape(match.key)}"]`);
  row?.scrollIntoView({ block: "center" });
}

function codeFindLineKey(filePath, lineIndex) {
  return `${filePath}:${lineIndex}`;
}

async function loadReviewRefs() {
  const refs = await getJson("/api/review-refs");
  state.refs = refs;
  ensureReviewDefaults();
  renderReviewControls();
}

function ensureReviewDefaults(options = {}) {
  if (state.currentSession) {
    state.review = reviewStateFromTarget(state.currentSession.reviewTarget);
    return;
  }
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
  if (state.review.mode === "paper" && state.review.paperId) params.set("paper", state.review.paperId);
  return params.toString();
}

function reviewRequestParams() {
  const params = new URLSearchParams(reviewParams());
  if (state.sessionParam) params.set("session", state.sessionParam);
  return params.toString();
}

function commentParams(extra = {}) {
  const params = new URLSearchParams(reviewRequestParams());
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
  if (state.currentReviewTarget?.mode === "paper") {
    const paper = state.diffFiles.find((file) => file.kind === "paper")?.paper;
    elements.repoMeta.replaceChildren(
      el("span", { className: "repo-path", title: state.repo.repoRoot }, state.repo.repoRoot),
      paper ? el("span", { className: "commit-summary" },
        el("span", { className: "commit-label" }, "Paper"),
        el("span", { className: "commit-subject" }, `${paper.pageCount} pages · ${paper.imageCount} images`),
      ) : undefined,
    );
    return;
  }
  const totals = diffTotals();
  elements.repoMeta.replaceChildren(
    el("span", { className: "repo-path", title: state.repo.repoRoot }, state.repo.repoRoot),
    renderCommitSummary("Current", state.reviewCommits.current),
    renderCommitSummary("Base", state.reviewCommits.base),
    el("span", { className: "repo-stats" },
      el("span", { className: "stat-add" }, `+${totals.additions}`),
      el("span", { className: "stat-delete" }, `-${totals.deletions}`),
    ),
  );
}

function renderCommitSummary(label, commit) {
  if (!commit?.shortSha) return undefined;
  const subject = commit.subject ? ` ${commit.subject}` : "";
  return el(
    "span",
    {
      className: "commit-summary",
      title: `${label} commit: ${commit.shortSha}${subject}`,
    },
    el("span", { className: "commit-label" }, label),
    el("span", { className: "commit-sha" }, commit.shortSha),
    commit.subject ? el("span", { className: "commit-subject" }, commit.subject) : undefined,
  );
}

function newSessionPayload() {
  return { reviewTarget: newSessionReviewTarget() };
}

function diffTotals() {
  return state.diffFiles.reduce((total, file) => ({
    additions: total.additions + file.additions,
    deletions: total.deletions + file.deletions,
  }), { additions: 0, deletions: 0 });
}

function renderReviewControls() {
  const isPaper = state.review.mode === "paper";
  elements.reviewMode.closest(".control").hidden = isPaper;
  if (!isPaper) elements.reviewMode.value = state.review.mode;
  elements.baseControl.hidden = isPaper || state.review.mode !== "base";
  elements.commitControl.hidden = isPaper || state.review.mode !== "commit";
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
  elements.commitRef.value = state.review.commit;
  setReviewControlsLocked(Boolean(state.currentSession));
}

function setReviewControlsLocked(locked) {
  elements.reviewMode.disabled = locked;
  elements.baseRef.disabled = locked;
  elements.commitRef.disabled = locked;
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
  if (state.review.mode === "paper") return "No parsed paper content.";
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
    fileIcon(node.path),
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
  syncCodeFindMatches();
  renderCodeFindBar();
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
  if (state.review.mode === "paper") return state.currentReviewTarget?.title || "Paper reading";
  if (state.review.mode === "base") return `Changes against ${state.review.base}`;
  if (state.review.mode === "commit") {
    const commit = state.refs.commits.find((item) => item.sha === state.review.commit);
    return commit ? `Commit ${commit.shortSha}` : "Commit";
  }
  return "Working tree changes";
}

function renderDiffFile(file) {
  if (file.kind === "paper") return renderPaperFile(file);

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
  let searchLineIndex = 0;
  for (const hunk of file.hunks) {
    const oldGap = Math.max(0, hunk.oldStart - previousOldLine - 1);
    const newGap = Math.max(0, hunk.newStart - previousNewLine - 1);
    const gap = Math.min(oldGap, newGap);
    if (gap > 0) body.append(renderFoldRow(file, previousOldLine + 1, previousNewLine + 1, gap));
    for (const line of hunk.lines) {
      body.append(renderDiffLine(file, line, codeFindLineKey(file.path, searchLineIndex)));
      searchLineIndex += 1;
    }
    previousOldLine = hunk.lines.reduce((lineNumber, line) => line.oldLine ?? lineNumber, previousOldLine);
    previousNewLine = hunk.lines.reduce((lineNumber, line) => line.newLine ?? lineNumber, previousNewLine);
  }
  const trailingGap = Number.isInteger(file.lineCount) ? Math.max(0, file.lineCount - previousNewLine) : 0;
  if (trailingGap > 0) body.append(renderFoldRow(file, previousOldLine + 1, previousNewLine + 1, trailingGap));
  card.append(body);
  return card;
}

function renderPaperFile(file) {
  const isActive = file.path === state.activeFile;
  const card = el("section", {
    className: `diff-file paper-file${isActive ? " is-active" : ""}`,
    id: fileAnchor(file.path),
    "data-file-path": file.path,
  });
  const paper = file.paper ?? {};
  card.append(el(
    "div",
    { className: "diff-file-header paper-file-header" },
    el("span", { className: "diff-file-path" }, paper.title || file.path),
    el("span", { className: "diff-file-stats" }, `${paper.pageCount ?? 0} pages · ${paper.imageCount ?? 0} images`),
  ));

  const viewer = el("div", { className: "paper-pdf-viewer" },
    el("div", { className: "paper-pdf-status" }, "Loading original PDF..."),
  );
  card.append(viewer);
  renderPdfDocument(file, viewer);

  const body = el("div", { className: "paper-body paper-markdown-fallback" });
  let searchLineIndex = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      body.append(renderPaperLine(file, line, {
        interactive: false,
        searchKey: codeFindLineKey(file.path, searchLineIndex),
      }));
      searchLineIndex += 1;
    }
  }
  card.append(el("details", { className: "paper-markdown-details" },
    el("summary", {}, "Extracted Markdown"),
    body,
  ));
  return card;
}

async function renderPdfDocument(file, viewer) {
  const paper = file.paper ?? {};
  const token = ++state.pdfRenderToken;
  try {
    const pdfjs = await loadPdfJsBrowser();
    if (token !== state.pdfRenderToken) return;
    const task = pdfjs.getDocument({
      url: paperAssetUrl(paper.id, paper.sourceFile || "source.pdf"),
      withCredentials: false,
    });
    const pdf = await task.promise;
    if (token !== state.pdfRenderToken) return;

    const pages = el("div", { className: "pdf-pages" });
    viewer.replaceChildren(pages);
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const pageShell = renderPdfPageShell(file, pageNumber);
      pages.append(pageShell);
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: pdfPageScale(page) });
      const canvas = pageShell.querySelector("canvas");
      const context = canvas.getContext("2d");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvasContext: context, viewport }).promise;
    }
  } catch (error) {
    viewer.replaceChildren(el("div", { className: "paper-pdf-status is-error" }, `Could not render PDF: ${error.message}`));
  }
}

function renderPdfPageShell(file, pageNumber) {
  const line = {
    type: "context",
    oldLine: pageNumber,
    newLine: pageNumber,
    content: `PDF page ${pageNumber}`,
    pdfPage: pageNumber,
  };
  const comments = commentsForLine(file.path, pageNumber);
  const canvas = el("canvas", { className: "pdf-canvas", "aria-label": `PDF page ${pageNumber}` });
  canvas.addEventListener("click", (event) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    openInlineForm(file, {
      ...line,
      pdfPoint: {
        x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)),
        y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)),
      },
    });
  });
  const markers = comments
    .map((comment) => ({ comment, point: pdfCommentPoint(comment) }))
    .filter((item) => item.point);
  const overlay = el("div", { className: "pdf-page-overlay", "aria-hidden": markers.length ? undefined : "true" });
  for (const { comment, point } of markers) {
    const marker = el("button", {
      className: `pdf-comment-marker${comment.status === "resolved" ? " is-resolved" : ""}`,
      type: "button",
      style: `left: ${point.x}%; top: ${point.y}%;`,
      title: comment.thread?.[0]?.body ?? "PDF comment",
    }, "");
    marker.addEventListener("click", (event) => {
      event.stopPropagation();
      state.activeCommentId = comment.id;
      scrollToCommentCard(comment.id);
      renderCommentsPanel();
    });
    overlay.append(marker);
  }
  const shell = el("section", {
    className: `pdf-page${comments.length ? " has-comment" : ""}`,
    id: lineAnchor(file.path, pageNumber),
    "data-file-path": file.path,
    "data-line-number": String(pageNumber),
    "data-page": String(pageNumber),
  });
  shell.append(
    el("div", { className: "pdf-page-toolbar" },
      lineCommentButton(file, line),
      el("span", {}, `Page ${pageNumber}`),
    ),
    el("div", { className: "pdf-page-frame" }, canvas, overlay),
  );
  if (comments.length > 0) {
    const inlineContainer = el("div", { className: "line-comments pdf-comments" });
    for (const comment of comments) {
      inlineContainer.append(renderCommentCard(comment));
    }
    shell.append(inlineContainer);
  }
  return shell;
}

function pdfCommentPoint(comment) {
  const match = String(comment.selectedText ?? "").match(/PDF page \d+ @ ([\d.]+)%, ([\d.]+)%/);
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

async function loadPdfJsBrowser() {
  if (pdfJsBrowserModule) return pdfJsBrowserModule;
  pdfJsBrowserModule = await import("/vendor/pdfjs/pdf.mjs");
  pdfJsBrowserModule.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.mjs";
  return pdfJsBrowserModule;
}

function pdfPageScale(page) {
  const viewport = page.getViewport({ scale: 1 });
  const available = Math.max(520, Math.min(980, elements.editor.clientWidth - 96));
  return Math.max(0.85, Math.min(1.7, available / viewport.width));
}

function renderPaperLine(file, line, options = {}) {
  const comments = line.newLine ? commentsForLine(file.path, line.newLine) : [];
  const row = el("div", {
    className: `paper-line${options.interactive === false ? " is-static" : ""}${comments.length ? " has-comment" : ""}${line.content.trim() ? "" : " is-blank"}`,
    id: options.interactive === false ? undefined : line.newLine ? lineAnchor(file.path, line.newLine) : undefined,
    "data-code-find-key": options.searchKey,
    "data-file-path": options.interactive === false || !line.newLine ? undefined : file.path,
    "data-line-number": options.interactive === false || !line.newLine ? undefined : String(line.newLine),
  });
  row.append(
    options.interactive === false
      ? undefined
      : line.newLine ? lineCommentButton(file, line) : el("div", { className: "line-comment-spacer" }, ""),
    renderPaperMarkdownLine(file, line.content, options.searchKey),
  );
  if (options.interactive !== false && comments.length > 0) {
    const inlineContainer = el("div", { className: "line-comments paper-comments" });
    for (const comment of comments) {
      inlineContainer.append(renderCommentCard(comment));
    }
    row.append(inlineContainer);
  }
  return row;
}

function renderPaperMarkdownLine(file, content, searchKey) {
  const text = content.trim();
  if (!text) return el("div", { className: "paper-text paper-spacer" }, "");
  const image = text.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
  if (image) {
    return el("figure", { className: "paper-image" },
      el("img", { src: paperAssetUrl(file.paper?.id, image[2]), alt: image[1] || "Paper image" }),
      image[1] ? el("figcaption", {}, image[1]) : undefined,
    );
  }
  const heading = text.match(/^(#{1,6})\s+(.+)$/);
  if (heading) {
    const level = Math.min(6, heading[1].length + 1);
    const headingNode = el(`h${level}`, { className: "paper-heading" }, renderPaperInline(heading[2], file.paper?.id));
    renderCodeSearchMarks(headingNode, searchKey);
    return headingNode;
  }
  if (text.startsWith(">")) {
    const quoteNode = el("blockquote", { className: "paper-quote" }, renderPaperInline(text.replace(/^>\s?/, ""), file.paper?.id));
    renderCodeSearchMarks(quoteNode, searchKey);
    return quoteNode;
  }
  const listItem = text.match(/^[-*]\s+(.+)$/);
  if (listItem) {
    const listNode = el("div", { className: "paper-list-item" }, renderPaperInline(listItem[1], file.paper?.id));
    renderCodeSearchMarks(listNode, searchKey);
    return listNode;
  }
  const paragraphNode = el("p", { className: "paper-text" }, renderPaperInline(text, file.paper?.id));
  renderCodeSearchMarks(paragraphNode, searchKey);
  return paragraphNode;
}

function paperSearchText(content) {
  const text = content.trim();
  if (!text) return "";
  const image = text.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
  if (image) return image[1] || "";
  const heading = text.match(/^(#{1,6})\s+(.+)$/);
  if (heading) return paperInlineSearchText(heading[2]);
  if (text.startsWith(">")) return paperInlineSearchText(text.replace(/^>\s?/, ""));
  const listItem = text.match(/^[-*]\s+(.+)$/);
  if (listItem) return paperInlineSearchText(listItem[1]);
  return paperInlineSearchText(text);
}

function paperInlineSearchText(text) {
  return text.replace(/`([^`]+)`|\[([^\]]+)\]\([^)]+\)/g, (_match, code, label) => code ?? label ?? "");
}

function renderPaperInline(text, paperId) {
  const fragment = document.createDocumentFragment();
  const pattern = /(`([^`]+)`)|(\[([^\]]+)\]\(([^)]+)\))/g;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) fragment.append(text.slice(lastIndex, match.index));
    if (match[2]) {
      fragment.append(el("code", {}, match[2]));
    } else {
      fragment.append(el("a", { href: paperAssetUrl(paperId, match[5]), target: "_blank", rel: "noreferrer" }, match[4]));
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) fragment.append(text.slice(lastIndex));
  return fragment;
}

function paperAssetUrl(paperId, assetPath) {
  if (!paperId || !assetPath) return assetPath;
  if (/^[a-z]+:\/\//i.test(assetPath)) return assetPath;
  const path = assetPath.replace(/^\.?\//, "");
  const url = `/api/papers/${encodeURIComponent(paperId)}/assets/${path.split("/").map(encodeURIComponent).join("/")}`;
  return apiUrl(url);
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
    label: "Hide unmodified lines",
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
  const params = new URLSearchParams(reviewRequestParams());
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

function renderDiffLine(file, line, searchKey) {
  const comments = line.newLine ? commentsForLine(file.path, line.newLine) : [];
  const row = el("div", {
    className: `diff-line ${line.type}${comments.length ? " has-comment" : ""}`,
    id: line.newLine ? lineAnchor(file.path, line.newLine) : undefined,
    "data-code-find-key": searchKey,
    "data-file-path": line.newLine ? file.path : undefined,
    "data-line-number": line.newLine ? String(line.newLine) : undefined,
  });
  row.append(
    el("div", { className: "old-line-number" }, line.oldLine ?? ""),
    el("div", { className: "new-line-number" }, line.newLine ?? ""),
    line.newLine ? lineCommentButton(file, line) : el("div", { className: "line-comment-spacer" }, ""),
    el("div", { className: "diff-marker" }, lineMarker(line.type)),
    renderCodeCell(file.path, line.content, searchKey),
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

function renderCodeCell(filePath, content, searchKey) {
  const cell = el("div", { className: "code-text" });
  cell.append(highlightLine(content, filePath));
  renderCodeSearchMarks(cell, searchKey);
  return cell;
}

function lineMarker(type) {
  if (type === "add") return "+";
  if (type === "delete") return "-";
  return "";
}

function lineCommentButton(file, line) {
  const isPaper = file.kind === "paper";
  const button = el("button", {
    className: "line-comment-button",
    type: "button",
    title: isPaper ? `Discuss page ${line.newLine}` : `Add question or task on line ${line.newLine}`,
  }, "+");
  button.addEventListener("click", () => openInlineForm(file, line));
  return button;
}

function openInlineForm(file, line) {
  closeInlineForms();
  let row = document.querySelector(`#${cssEscape(lineAnchor(file.path, line.newLine))}`);
  if (!row) {
    renderDiff();
    row = document.querySelector(`#${cssEscape(lineAnchor(file.path, line.newLine))}`);
  }
  if (!row) return;
  let container = row.querySelector(".line-comments");
  if (!container) {
    container = el("div", { className: file.kind === "paper" ? "line-comments pdf-comments" : "line-comments" });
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
    const payload = await postJson("/api/comments", buildCommentPayload(file, line, body, intent));
    form.remove();
    await refreshCommentsOnly({ preserveScroll: true });
    scrollToLineWhenReady(file.path, line.newLine);
    handleCodexNotification(payload, payload.comment);
  });
  form.querySelector('[data-action="cancel"]').addEventListener("click", closeInlineForms);
  container.prepend(form);
  form.querySelector("textarea").focus();
}

function closeInlineForms() {
  for (const form of document.querySelectorAll(".inline-form")) {
    form.remove();
  }
}

function renderVisibleInlineComments() {
  for (const row of elements.editor.querySelectorAll("[data-file-path][data-line-number]")) {
    const filePath = row.dataset.filePath;
    const lineNumber = Number(row.dataset.lineNumber);
    if (!filePath || !Number.isFinite(lineNumber)) continue;
    const comments = commentsForLine(filePath, lineNumber);
    renderInlineCommentsForRow(row, comments);
  }
}

function renderInlineCommentsForRow(row, comments) {
  const existing = [...row.children].find((child) => child.classList?.contains("line-comments"));
  const forms = existing ? [...existing.children].filter((child) => child.matches(".inline-form")) : [];
  if (comments.length === 0 && forms.length === 0) {
    existing?.remove();
    row.classList.remove("has-comment");
    return;
  }
  const container = existing ?? el("div", { className: inlineCommentContainerClass(row) });
  for (const card of container.querySelectorAll(":scope > .comment-card")) {
    card.remove();
  }
  for (const comment of comments) {
    container.append(renderCommentCard(comment));
  }
  if (!existing) row.append(container);
  row.classList.toggle("has-comment", comments.length > 0);
}

function inlineCommentContainerClass(row) {
  if (row.classList.contains("pdf-page")) return "line-comments pdf-comments";
  if (row.classList.contains("paper-line")) return "line-comments paper-comments";
  return "line-comments";
}

function setupCommentIntentControls(form) {
  const textarea = form.querySelector("textarea");
  const submitButton = form.querySelector('button[type="submit"]');
  const sync = () => {
    const intent = new FormData(form).get("intent") === "task" ? "task" : "question";
    if (state.review.mode === "paper") {
      textarea.placeholder = intent === "task" ? "Ask Codex to turn this into a reading note" : "Ask Codex about this passage";
    } else {
      textarea.placeholder = intent === "task" ? "Tell Codex what to change" : "Ask Codex to explain this code";
    }
    submitButton.textContent = intent === "task" ? "Add task" : "Add question";
  };
  for (const input of form.querySelectorAll('input[name="intent"]')) {
    input.addEventListener("change", sync);
  }
  sync();
}

function buildCommentPayload(file, line, body, intent) {
  if (file.kind === "paper" && line.pdfPage) {
    const selectedText = line.pdfPoint
      ? `PDF page ${line.pdfPage} @ ${line.pdfPoint.x.toFixed(1)}%, ${line.pdfPoint.y.toFixed(1)}%`
      : `PDF page ${line.pdfPage}`;
    return {
      filePath: file.path,
      sessionId: state.sessionParam || null,
      side: "working",
      startLine: line.pdfPage,
      endLine: line.pdfPage,
      selectedText,
      contextBefore: [],
      contextAfter: [],
      reviewTarget: state.currentReviewTarget ?? { ...state.review },
      intent,
      body,
    };
  }
  const hunkLines = file.hunks.flatMap((hunk) => hunk.lines);
  const index = hunkLines.indexOf(line);
  return {
    filePath: file.path,
    sessionId: state.sessionParam || null,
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
  if (file.kind === "paper" && comment.reviewTarget?.mode === "paper") {
    const pageNumber = Number(comment.startLine);
    if (Number.isFinite(pageNumber) && pageNumber >= 1 && pageNumber <= (file.paper?.pageCount ?? 0)) {
      return { lineNumber: pageNumber };
    }
  }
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
    { className: "comment-location", type: "button", title: formatCommentLocation(comment, locationLine) },
    formatCommentLocation(comment, locationLine),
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
  for (const [index, message] of comment.thread.entries()) {
    thread.append(renderMessage(message, {
      hasLaterCodexReply: comment.thread.slice(index + 1).some((item) => item.author === "codex"),
    }));
  }
  if (!options.compact && comment.status !== "resolved") {
    thread.append(renderReplyForm(comment));
  }
  card.append(thread);

  if (!options.compact) {
    const actions = el("div", { className: "comment-actions" });
    if (canRetryCodexNotification(comment)) {
      const retryCodexButton = el("button", { type: "button", "data-action": "retry-codex" }, "Retry Codex");
      retryCodexButton.addEventListener("click", async () => {
        const payload = await postJson(`/api/comments/${encodeURIComponent(comment.id)}/notify`, {});
        await refreshCommentsOnly({ preserveScroll: true });
        handleCodexNotification(payload, payload.comment);
      });
      actions.append(retryCodexButton);
    }
    if (comment.status !== "resolved") {
      const resolveButton = el("button", { type: "button", "data-action": "resolve" }, "Resolve");
      resolveButton.addEventListener("click", async () => {
        await postJson(`/api/comments/${encodeURIComponent(comment.id)}/resolve`, {});
        await refreshCommentsOnly({ preserveScroll: true });
      });
      actions.append(resolveButton);
    }
    const deleteButton = el("button", { type: "button", className: "danger-button", "data-action": "delete" }, "Delete");
    deleteButton.addEventListener("click", async () => {
      const confirmed = window.confirm("Delete this comment thread?");
      if (!confirmed) return;
      await deleteJson(`/api/comments/${encodeURIComponent(comment.id)}`);
      await refreshCommentsOnly({ preserveScroll: true });
    });
    actions.append(deleteButton);
    card.append(actions);
  }
  return card;
}

function canRetryCodexNotification(comment) {
  if (!state.currentSession || comment.status === "resolved") return false;
  const latest = comment.thread.at(-1);
  if (!latest || latest.author !== "user") return false;
  const status = latest.codexNotification?.status;
  return status === "failed" || status === "skipped";
}

function formatCommentLocation(comment, lineNumber) {
  if (comment.reviewTarget?.mode === "paper") return `Paper P${lineNumber}`;
  return `${comment.filePath}:${lineNumber}`;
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

function renderMessage(message, options = {}) {
  const collapsible = isMessageCollapsible(message);
  const expanded = state.expandedMessages.has(messageCollapseKey(message));
  const collapsed = collapsible && !expanded;
  const body = el("div", {
    className: `message-body${message.author === "codex" ? " is-structured" : ""}${collapsible ? " is-collapsible" : ""}${collapsed ? " is-collapsed" : ""}`,
  });
  if (message.author === "codex") {
    body.append(renderStructuredText(message.body));
  } else {
    body.textContent = message.body;
  }
  const content = el("div", { className: "message-content" },
    el("div", { className: "message-meta" }, `${message.author} · ${formatDate(message.createdAt)}`),
    body,
  );
  if (collapsible) {
    const toggle = el("button", {
      className: "message-collapse-button",
      type: "button",
      "data-action": "toggle-message-collapse",
      "aria-expanded": expanded ? "true" : "false",
      title: expanded ? "Collapse message" : "Expand message",
    }, expanded ? "Collapse" : "Show more");
    toggle.addEventListener("click", () => {
      toggleMessageCollapse(message);
    });
    content.append(toggle);
  }
  if (message.codexNotification) {
    const notification = renderCodexNotification(message.codexNotification, options);
    if (notification) content.append(notification);
  }
  return el("div", { className: `message ${message.author}` },
    el("img", {
      className: "message-avatar",
      src: message.author === "codex" ? "/avatar-codex.png" : "/avatar-user.png",
      alt: "",
      "aria-hidden": "true",
    }),
    content,
  );
}

function isMessageCollapsible(message) {
  const text = String(message.body ?? "");
  return text.length > MESSAGE_COLLAPSE_CHAR_THRESHOLD
    || text.split(/\r?\n/).length > MESSAGE_COLLAPSE_LINE_THRESHOLD;
}

function messageCollapseKey(message) {
  return message.id ?? `${message.author}:${message.createdAt ?? ""}:${String(message.body ?? "").length}`;
}

function toggleMessageCollapse(message) {
  const key = messageCollapseKey(message);
  if (state.expandedMessages.has(key)) state.expandedMessages.delete(key);
  else state.expandedMessages.add(key);
  renderVisibleInlineComments();
  renderCommentsPanel();
}

function renderCodexNotification(notification, options = {}) {
  if ((notification.status === "queued" || notification.status === "sent") && options.hasLaterCodexReply) return null;
  const detail = notification.status === "queued"
    ? "Queued for Codex"
    : notification.status === "sent"
    ? "Sent to Codex · waiting for reply"
    : notification.status === "failed"
      ? `Codex notify failed${notification.error ? `: ${notification.error}` : ""}`
      : "Not sent to Codex";
  return el("div", { className: `codex-delivery ${notification.status}` }, detail);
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
    const payload = await postJson(`/api/comments/${encodeURIComponent(comment.id)}/reply`, {
      body,
      author: "user",
      notifyCodex: true,
    });
    await refreshCommentsOnly({ preserveScroll: true });
    handleCodexNotification(payload, payload.comment);
  });
  return form;
}

function handleCodexNotification(payload, comment) {
  if (payload.codexNotification?.error) {
    console.warn(`Codex notify failed: ${payload.codexNotification.error}`);
    return;
  }
  if (!payload.codexNotification?.ok || !comment?.id) return;
  scheduleCodexReplyPoll({ restart: true });
}

function syncCodexReplyPolling() {
  if (!state.comments.some((comment) => comment.pendingCodex)) {
    clearCodexReplyPoll();
    return;
  }
  scheduleCodexReplyPoll();
}

function scheduleCodexReplyPoll(options = {}) {
  if (options.restart || !state.codexReplyPollDeadline) {
    state.codexReplyPollDeadline = Date.now() + CODEX_REPLY_POLL_WINDOW_MS;
  }
  if (Date.now() > state.codexReplyPollDeadline || state.codexReplyPollTimer) return;
  state.codexReplyPollTimer = window.setTimeout(async () => {
    state.codexReplyPollTimer = null;
    try {
      await refreshCommentsOnly({ preserveScroll: true });
    } catch (error) {
      console.warn(`Codex reply polling failed: ${error.message}`);
    }
  }, CODEX_REPLY_POLL_INTERVAL_MS);
}

function clearCodexReplyPoll() {
  state.codexReplyPollDeadline = 0;
  if (state.codexReplyPollTimer) {
    window.clearTimeout(state.codexReplyPollTimer);
    state.codexReplyPollTimer = null;
  }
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
  if (target.mode === "paper") return target.paperId === state.review.paperId;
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

function scheduleActiveFileFromScroll() {
  if (activeFileScrollFrame !== null) return;
  activeFileScrollFrame = requestAnimationFrame(() => {
    activeFileScrollFrame = null;
    updateActiveFileFromScroll();
  });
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
  scrollToLineWhenReady(filePath, lineNumber);
}

function scrollToLineWhenReady(filePath, lineNumber, attempts = 24) {
  const selector = `#${cssEscape(lineAnchor(filePath, lineNumber))}`;
  const row = document.querySelector(selector);
  if (row) {
    row.scrollIntoView({ block: "center" });
    return;
  }
  if (attempts <= 0) return;
  setTimeout(() => scrollToLineWhenReady(filePath, lineNumber, attempts - 1), 80);
}

function scrollToCommentCard(commentId) {
  const card = document.querySelector(`.comment-card[data-comment-id="${cssEscape(commentId)}"]`);
  card?.scrollIntoView({ block: "center" });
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

function fileIcon(filePath) {
  const info = fileKindInfo(filePath);
  const symbolClass = info.icon || info.image ? "file-symbol" : "file-label";
  const node = el("span", {
    className: `file-kind ${info.kind} ${symbolClass}`,
    title: info.title ?? info.label,
  });
  if (info.image) node.append(el("img", { className: "file-icon-image", src: info.image, alt: "", "aria-hidden": "true" }));
  else if (info.icon) node.append(fileSvgIcon(info.icon));
  else node.append(info.label);
  return node;
}

function fileKindInfo(filePath) {
  const name = filePath.split("/").pop()?.toLowerCase() ?? "";
  const extension = name.includes(".") ? name.split(".").pop() : "";
  if (["dockerfile", "containerfile"].includes(name)) return { kind: "kind-docker", label: "DK" };
  if (["makefile", "cmakelists.txt"].includes(name)) return { kind: "kind-build", label: "MK" };
  if (["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].includes(name)) return { kind: "kind-build", label: "BLD" };
  if (["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb"].includes(name)) return { kind: "kind-package", label: "PKG" };
  if (["pyproject.toml", "poetry.lock"].includes(name)) return { kind: "kind-config", label: "Config", icon: "file" };
  if (["requirements.txt", "pipfile", "pipfile.lock"].includes(name)) return { kind: "kind-python", label: "PY" };
  if ([".gitignore", ".gitattributes", ".gitmodules", ".gitkeep"].includes(name)) return { kind: "kind-git", label: "Git", icon: "git" };
  if ([".env", ".env.local", ".editorconfig"].includes(name)) return { kind: "kind-config", label: "Config", icon: "file" };
  if (["license", "license.md", "license.txt", "notice", "notice.txt"].includes(name)) return { kind: "kind-doc", label: "LIC" };
  if (["readme", "readme.md", "readme.txt"].includes(name)) return { kind: "kind-md", label: "M↓" };

  if (["js", "mjs", "cjs", "jsx"].includes(extension)) return { kind: "kind-js", label: "JS" };
  if (["ts", "tsx", "mts", "cts"].includes(extension)) return { kind: "kind-ts", label: "TS" };
  if (extension === "java") return { kind: "kind-java", label: "Java", icon: "java" };
  if (["scala", "sc"].includes(extension)) return { kind: "kind-scala", label: "Scala", icon: "scala" };
  if (extension === "py") return { kind: "kind-python", label: "Python", icon: "python" };
  if (extension === "go") return { kind: "kind-go", label: "GO" };
  if (extension === "rs") return { kind: "kind-rust", label: "Rust", image: "/rust-file-icon.png" };
  if (["c", "h"].includes(extension)) return { kind: "kind-c", label: "C" };
  if (["cc", "cpp", "cxx", "hpp", "hh", "hxx"].includes(extension)) return { kind: "kind-cpp", label: "C++" };
  if (["kt", "kts"].includes(extension)) return { kind: "kind-kotlin", label: "KT" };
  if (["sh", "bash", "zsh", "fish"].includes(extension)) return { kind: "kind-shell", label: "SH" };
  if (extension === "sql") return { kind: "kind-sql", label: "SQL" };
  if (extension === "html" || extension === "htm") return { kind: "kind-html", label: "HTML" };
  if (extension === "css") return { kind: "kind-css", label: "CSS" };
  if (["scss", "sass", "less"].includes(extension)) return { kind: "kind-css", label: "CSS" };
  if (extension === "md" || extension === "markdown") return { kind: "kind-md", label: "M↓" };
  if (extension === "json" || extension === "jsonl") return { kind: "kind-json", label: "JSON" };
  if (["yaml", "yml", "toml", "ini", "conf", "cfg", "properties", "env"].includes(extension)) return { kind: "kind-config", label: "Config", icon: "file" };
  if (["xml", "xsd", "xsl"].includes(extension)) return { kind: "kind-xml", label: "XML" };
  if (["csv", "tsv", "parquet", "avro", "orc"].includes(extension)) return { kind: "kind-data", label: "DATA" };
  if (["txt", "log", "out", "err"].includes(extension)) return { kind: "kind-text", label: "TXT" };
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp"].includes(extension)) return { kind: "kind-image", label: "Image", icon: "image" };
  if (extension === "pdf") return { kind: "kind-pdf", label: "PDF" };
  if (["doc", "docx", "rtf"].includes(extension)) return { kind: "kind-doc", label: "DOC" };
  if (["xls", "xlsx"].includes(extension)) return { kind: "kind-sheet", label: "XLS" };
  if (["ppt", "pptx"].includes(extension)) return { kind: "kind-slide", label: "PPT" };
  if (["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar"].includes(extension)) return { kind: "kind-archive", label: "ZIP" };
  if (["jar", "war", "class"].includes(extension)) return { kind: "kind-java", label: "Java", icon: "java" };
  return { kind: "kind-file", label: "File", icon: "file" };
}

function fileSvgIcon(name) {
  if (name === "git") {
    return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
      svg("path", { d: "M12 2 22 12 12 22 2 12 12 2Z", class: "file-icon-fill" }),
      svg("path", {
        d: "M9 7v6a3 3 0 0 0 3 3h3M9 7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm6 8a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm0-6a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z",
        class: "file-icon-stroke",
      }),
    ]);
  }
  if (name === "python") {
    return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
      svg("path", { d: "M11.6 3h3.1c2 0 3.3 1.2 3.3 3.2V10h-6.1c-2 0-3.5 1.4-3.5 3.3v1.1H6.1C4.2 14.4 3 13.2 3 11.3V9.6c0-1.9 1.2-3.1 3.1-3.1h5.5V5.2H8.4V3.9c.9-.6 1.9-.9 3.2-.9Z", class: "file-icon-fill primary" }),
      svg("path", { d: "M12.4 21H9.3C7.3 21 6 19.8 6 17.8V14h6.1c2 0 3.5-1.4 3.5-3.3V9.6h2.3c1.9 0 3.1 1.2 3.1 3.1v1.7c0 1.9-1.2 3.1-3.1 3.1h-5.5v1.3h3.2v1.3c-.9.6-1.9.9-3.2.9Z", class: "file-icon-fill secondary" }),
      svg("circle", { cx: "14.8", cy: "5.6", r: "0.8", class: "file-icon-dot light" }),
      svg("circle", { cx: "9.2", cy: "18.4", r: "0.8", class: "file-icon-dot dark" }),
    ]);
  }
  if (name === "java") {
    return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
      svg("path", { d: "M8 14.2h7.6v1.4c0 2.2-1.8 4-4 4h-.9c-2.2 0-4-1.8-4-4v-1.4H8Z", class: "file-icon-fill cup" }),
      svg("path", { d: "M15.4 15h1.3c1 0 1.8.7 1.8 1.6s-.8 1.7-1.8 1.7h-1.3", class: "file-icon-stroke cup-stroke" }),
      svg("path", { d: "M7 20.6h9.2", class: "file-icon-stroke saucer" }),
      svg("path", { d: "M10.3 12.3c-1.4-1.1 1.6-1.5.4-2.9M12.7 12.2c-1.3-1 1.8-1.7.5-3.1M9.8 7.5c2.8.8 5.4.4 6.5-.5", class: "file-icon-stroke steam" }),
    ]);
  }
  if (name === "scala") {
    return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
      svg("path", { d: "M6 5.2c3.5 1.4 7.5 1.4 12 0v3.2c-4.5 1.4-8.5 1.4-12 0V5.2Z", class: "file-icon-fill top" }),
      svg("path", { d: "M6 10.4c3.5 1.4 7.5 1.4 12 0v3.2c-4.5 1.4-8.5 1.4-12 0v-3.2Z", class: "file-icon-fill middle" }),
      svg("path", { d: "M6 15.6c3.5 1.4 7.5 1.4 12 0v3.2c-4.5 1.4-8.5 1.4-12 0v-3.2Z", class: "file-icon-fill bottom" }),
    ]);
  }
  if (name === "image") {
    return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
      svg("path", { d: "M5 4h14v16H5V4Z", class: "file-icon-fill muted" }),
      svg("path", { d: "m7 17 3.4-4 2.4 2.6 2.1-2.2L18 17H7Z", class: "file-icon-fill accent" }),
      svg("circle", { cx: "15.5", cy: "8", r: "1.5", class: "file-icon-dot accent" }),
    ]);
  }
  return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
    svg("path", { d: "M6 3h8l4 4v14H6V3Z", class: "file-icon-fill muted" }),
    svg("path", { d: "M14 3v5h5", class: "file-icon-fold" }),
  ]);
}

function svg(tagName, props = {}, children = []) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tagName);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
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

function renderCodeSearchMarks(root, searchKey) {
  const ranges = state.codeFind.matches.filter((match) => match.key === searchKey);
  if (!ranges.length) return root;
  const activeMatch = activeCodeFindMatch();
  const textNodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  let nodeStart = 0;
  for (const textNode of textNodes) {
    const text = textNode.nodeValue ?? "";
    const nodeEnd = nodeStart + text.length;
    const overlappingRanges = ranges.filter((range) => range.start < nodeEnd && range.end > nodeStart);
    if (!overlappingRanges.length) {
      nodeStart = nodeEnd;
      continue;
    }

    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const range of overlappingRanges) {
      const start = Math.max(0, range.start - nodeStart);
      const end = Math.min(text.length, range.end - nodeStart);
      if (start > cursor) fragment.append(text.slice(cursor, start));
      const isActive = activeMatch?.key === range.key && activeMatch.start === range.start;
      fragment.append(el("mark", {
        className: `code-find-match${isActive ? " is-active" : ""}`,
      }, text.slice(start, end)));
      cursor = end;
    }
    if (cursor < text.length) fragment.append(text.slice(cursor));
    textNode.replaceWith(fragment);
    nodeStart = nodeEnd;
  }
  return root;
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

function shortId(value) {
  const text = String(value ?? "");
  return text.length > 12 ? text.slice(0, 12) : text;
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
