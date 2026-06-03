const state = {
  repo: null,
  files: [],
  activeFile: null,
  activeContent: "",
  comments: [],
  showStatus: "open",
};

const elements = {
  repoMeta: document.querySelector("#repoMeta"),
  refreshButton: document.querySelector("#refreshButton"),
  openOnlyButton: document.querySelector("#openOnlyButton"),
  allCommentsButton: document.querySelector("#allCommentsButton"),
  fileList: document.querySelector("#fileList"),
  activeFile: document.querySelector("#activeFile"),
  lineCount: document.querySelector("#lineCount"),
  editor: document.querySelector("#editor"),
  commentsList: document.querySelector("#commentsList"),
  commentFormTemplate: document.querySelector("#commentFormTemplate"),
};

elements.refreshButton.addEventListener("click", () => refresh());
elements.openOnlyButton.addEventListener("click", () => setStatusFilter("open"));
elements.allCommentsButton.addEventListener("click", () => setStatusFilter(undefined));

await refresh();

async function refresh() {
  const [repo, files, comments] = await Promise.all([
    getJson("/api/repo"),
    getJson("/api/files"),
    getJson(`/api/comments${state.showStatus ? `?status=${state.showStatus}` : ""}`),
  ]);
  state.repo = repo;
  state.files = files.files;
  state.comments = comments.comments;
  renderRepo();
  renderFiles();
  renderCommentsPanel();
  if (state.activeFile) {
    await openFile(state.activeFile, { preserveScroll: true });
  }
}

function setStatusFilter(status) {
  state.showStatus = status;
  elements.openOnlyButton.classList.toggle("is-active", status === "open");
  elements.allCommentsButton.classList.toggle("is-active", !status);
  refresh();
}

function renderRepo() {
  const branch = state.repo.branch ? ` ${state.repo.branch}` : "";
  const head = state.repo.head ? ` @ ${state.repo.head}` : "";
  elements.repoMeta.textContent = `${state.repo.repoRoot}${branch}${head}`;
}

function renderFiles() {
  elements.fileList.replaceChildren();
  if (state.files.length === 0) {
    elements.fileList.append(el("div", { className: "muted" }, "No files found."));
    return;
  }
  for (const filePath of state.files) {
    const count = state.comments.filter((comment) => comment.filePath === filePath).length;
    const button = el(
      "button",
      {
        className: `file-button${state.activeFile === filePath ? " is-active" : ""}`,
        type: "button",
        title: filePath,
      },
      el("span", {}, filePath),
      count ? el("strong", {}, String(count)) : "",
    );
    button.addEventListener("click", () => openFile(filePath));
    elements.fileList.append(button);
  }
}

async function openFile(filePath, options = {}) {
  const before = options.preserveScroll ? elements.editor.scrollTop : 0;
  const payload = await getJson(`/api/file?path=${encodeURIComponent(filePath)}`);
  state.activeFile = payload.filePath;
  state.activeContent = payload.content;
  renderFiles();
  renderEditor();
  if (options.preserveScroll) elements.editor.scrollTop = before;
}

function renderEditor() {
  const lines = state.activeContent.split("\n");
  if (lines.at(-1) === "") lines.pop();
  elements.activeFile.textContent = state.activeFile;
  elements.lineCount.textContent = `${lines.length} lines`;
  elements.editor.classList.remove("empty-state");
  elements.editor.replaceChildren();

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const comments = commentsForLine(state.activeFile, lineNumber);
    const row = el("div", {
      className: `code-line${comments.length ? " has-comment" : ""}`,
      id: `line-${lineNumber}`,
    });
    row.append(
      el("div", { className: "line-number" }, String(lineNumber)),
      lineCommentButton(lineNumber),
      el("div", { className: "code-text" }, line || " "),
    );
    const inlineContainer = el("div", { className: "line-comments" });
    for (const comment of comments) {
      inlineContainer.append(renderCommentCard(comment, { compact: true }));
    }
    row.append(inlineContainer);
    elements.editor.append(row);
  });
}

function lineCommentButton(lineNumber) {
  const button = el("button", {
    className: "line-comment-button",
    type: "button",
    title: `Comment on line ${lineNumber}`,
  }, "+");
  button.addEventListener("click", () => openInlineForm(lineNumber));
  return button;
}

function openInlineForm(lineNumber) {
  renderEditor();
  const row = document.querySelector(`#line-${lineNumber}`);
  const container = row.querySelector(".line-comments");
  const form = elements.commentFormTemplate.content.firstElementChild.cloneNode(true);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = new FormData(form).get("body").trim();
    if (!body) return;
    await postJson("/api/comments", buildCommentPayload(lineNumber, body));
    await refresh();
    document.querySelector(`#line-${lineNumber}`)?.scrollIntoView({ block: "center" });
  });
  form.querySelector('[data-action="cancel"]').addEventListener("click", () => renderEditor());
  container.prepend(form);
  form.querySelector("textarea").focus();
}

function buildCommentPayload(lineNumber, body) {
  const lines = state.activeContent.split("\n");
  return {
    filePath: state.activeFile,
    side: "working",
    startLine: lineNumber,
    endLine: lineNumber,
    selectedText: lines[lineNumber - 1] ?? "",
    contextBefore: lines.slice(Math.max(0, lineNumber - 4), lineNumber - 1),
    contextAfter: lines.slice(lineNumber, lineNumber + 3),
    body,
  };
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
    className: `comment-card${comment.status === "resolved" ? " is-resolved" : ""}`,
  });
  const location = el(
    "button",
    { className: "comment-location", type: "button", title: `${comment.filePath}:${comment.startLine}` },
    `${comment.filePath}:${comment.startLine}`,
  );
  location.addEventListener("click", async () => {
    if (state.activeFile !== comment.filePath) await openFile(comment.filePath);
    document.querySelector(`#line-${comment.startLine}`)?.scrollIntoView({ block: "center" });
  });
  card.append(
    el("div", { className: "comment-card-header" },
      location,
      el("span", { className: `comment-status ${comment.status}` }, comment.status),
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
    && comment.startLine <= lineNumber
    && comment.endLine >= lineNumber
  );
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
  const response = await fetch(url);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? response.statusText);
  return payload;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? response.statusText);
  return payload;
}

function el(tagName, props = {}, ...children) {
  const node = document.createElement(tagName);
  for (const [key, value] of Object.entries(props)) {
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
