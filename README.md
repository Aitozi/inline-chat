# inline-chat

Local pre-commit code review surface for Codex workflows.

## MVP

- Local Web UI for browsing repo files and adding inline comments.
- GitHub-style file tree and code review surface.
- Lightweight syntax highlighting for common source files.
- Review modes for the working tree, changes against a base branch, or one commit.
- Git-local comment storage under `.git/inline-chat/sessions/<session-id>/comments.jsonl`.
- Review sessions at `.git/inline-chat/sessions.jsonl` so repeated reviews in
  the same repository do not share active comments by accident.
- CLI for Codex to list, inspect, reply to, and resolve comments.
- Review-target isolation so branch/base/commit reviews do not share active
  inline comments by accident.
- Outdated comment marking when the original target or line anchor no longer
  matches the current diff.

## Run

```bash
npm run service:start -- --repo /path/to/repo --port 48000
```

This starts one background Node service for the shared local service, writes a
pid file under `/tmp/inline-chat-<port>.pid`, and prints the repo-specific review
URL. One inline-chat service can review multiple repositories by opening
different URLs with `?repo=<repo-root>`.

Useful service commands:

```bash
npm run service:status -- --port 48000
npm run service:restart -- --repo /path/to/repo --port 48000
npm run service:stop -- --port 48000
```

Use `npm start` when you want to run the service in the foreground for
debugging.

For paper reading, open `http://localhost:48000/paper?repo=<repo-root>`. The
paper reader has a separate entry point from the code review UI while reusing
the same local service, session store, comment threads, and Codex binding.

If `serve` finds an existing inline-chat service on the requested port, it
prints the repo-specific review URL for that shared service instead of starting
a second process.

## macOS app

inline-chat can also run as a local macOS desktop app. The Electron shell starts
the same Node server on a private localhost port and opens the existing review
UI in a native window.

```bash
npm run app
```

Open a repository from the launcher with `Browse`, or use `File -> Open
Repository...` / `Cmd+O`. To launch directly into a repository:

```bash
npm run app -- --repo /path/to/repo
```

To build an unsigned local `.app` directory:

```bash
npm run app:pack
```

The packaged app is written under `dist/`. The app stores review sessions and
comments in the selected repository's `.git/inline-chat/` directory, the same as
the CLI and browser service.

## CLI

```bash
node ./bin/inline-chat.js service start --repo /path/to/repo --port 48000
node ./bin/inline-chat.js service status --port 48000
node ./bin/inline-chat.js service restart --repo /path/to/repo --port 48000
node ./bin/inline-chat.js service stop --port 48000
node ./bin/inline-chat.js comments list --open --json --session <session-id>
node ./bin/inline-chat.js comments watch --json --session <session-id> --repo /path/to/repo
node ./bin/inline-chat.js comments migrate --repo /path/to/repo
node ./bin/inline-chat.js comments show <comment-id> --json
node ./bin/inline-chat.js comments create --file <path> --line <n> --body "Why is this needed?" --intent question --session <session-id>
node ./bin/inline-chat.js comments reply <comment-id> --body "Fixed in the working tree."
node ./bin/inline-chat.js comments update <comment-id> --body "Corrected reply text."
node ./bin/inline-chat.js comments resolve <comment-id>
node ./bin/inline-chat.js comments delete <comment-id>
node ./bin/inline-chat.js stop --port 48000
node ./bin/inline-chat.js url --repo /path/to/repo --port 48000
```

## Codex thread binding

Each review session can be bound to an existing Codex thread id from the review
toolbar. The binding is stored on the review session in
`.git/inline-chat/sessions.jsonl`, not on individual comments.

After a session is bound, replying as the user in inline-chat asks the local
Codex runtime to resume that thread and start a new turn with the repository,
session, review target, and comment id. Codex should then inspect the comment
and reply through the inline-chat CLI.

Comments are stored inside the reviewed repository's git directory, so Codex can
read and update them before code is pushed to a remote review system without
adding generated review state to the working tree. New comments are written to
the active session's own `comments.jsonl` file.

Each new review should use a review session. The session id is stored on new
comments and is passed in review URLs as `?session=<session-id>`, which keeps
multiple reviews of the same repository separate even when they use the same
branch, base, or commit target.

Run `comments migrate` once in older repositories to split the legacy
`.git/inline-chat/comments.jsonl` log into per-session comment logs. The command
creates deterministic legacy sessions for old comments that did not have a
session id, writes a `.git/inline-chat/comments.jsonl.migrated` marker, and
leaves the original legacy file in place.

`comments update` edits the latest thread message by appending a
`message_updated` event to the local JSONL store. Pass `--message <message-id>`
when an older thread message needs to be corrected.

`comments delete` removes a whole comment thread from active views by appending
a `comment_deleted` event. The JSONL log remains append-only.

## Review workflows

inline-chat supports two different local review intents:

- `Human code review`: use inline comments to ask questions or record concerns
  while reviewing another person's code. These comments are review discussion,
  not edit instructions. Codex should answer in the comment thread when asked,
  but should not change the reviewed code unless the user explicitly asks for a
  patch.
- `Agent-directed code changes`: use inline comments as tasks for Codex or
  another coding agent while reviewing AI-generated changes. In this mode,
  comments can request code changes. The agent should inspect the comment,
  modify the working tree when needed, run focused validation, and reply with
  what changed.

The comment store is shared by both workflows. The expected behavior is decided
by the active agent workflow, not by the storage path alone.

## Paper reading

Open `/paper?repo=<repo-root>`, use `Import PDF`, and inline-paper will store the
PDF under `.git/inline-chat/papers/<paper-id>/`, extract Markdown, and create a
`Paper` session. The paper reader is a separate UI entry from inline-chat code
review, but reuses the normal comment thread, status filter, session isolation,
and Codex thread binding.

PDF import defaults to text-first Markdown extraction for responsiveness. Enable
`Extract images` when image assets should also be written and referenced from
the generated Markdown.

Imported papers keep:

- `source.pdf`, linked from the generated Markdown;
- `paper.md`, used by the reader view;
- extracted embedded images under `assets/`, referenced from `paper.md`.

The current parser uses PDF text extraction and best-effort embedded image
extraction. It does not yet perform OCR, translate into bilingual columns, or
reconstruct complex figures/tables perfectly.

Each inline comment also has an intent:

- `Question`: ask Codex to explain code, behavior, or risk. Codex should reply
  in the thread and not modify code.
- `Task`: tell Codex what should change. Codex may only modify code when the
  active workflow is `Agent-directed code changes`; in human code review, a
  task remains discussion unless the user explicitly authorizes edits.

The effective behavior is:

- `Human code review` + `Question`: reply only.
- `Human code review` + `Task`: reply only, or ask for explicit authorization
  before changing code.
- `Agent-directed code changes` + `Question`: reply only.
- `Agent-directed code changes` + `Task`: modify code, validate, reply, and
  leave the comment open for the user to confirm and resolve.

## Review modes

inline-chat has three review modes. Each mode chooses a different Git target,
so the same repository can legitimately show an empty diff in one mode and
changed files in another.

### `Working tree`

`Working tree` reviews the current uncommitted tracked-file changes against the
current `HEAD` commit. It is for pre-commit review of edits that are still in
the local checkout.

This mode is equivalent to reviewing the parsed output of:

```bash
git diff HEAD --no-ext-diff --unified=4 --diff-filter=ACMRT --
```

It includes:

- tracked files modified but not staged;
- tracked files already staged with `git add`;
- new files that have been staged with `git add`;
- renamed, copied, modified, and type-changed files.

It does not include:

- new untracked files that have not been staged with `git add`;
- changes that have already been committed to `HEAD`;
- deleted files, because the current diff filter excludes `D`;
- an initial repository before the first commit, because there is no `HEAD` to
  compare against.

If code has just been committed and the working tree is clean, this mode shows
no files. To review that commit, use `Commit` mode. To review future edits, make
new changes after the commit or stage new files before refreshing the diff.

### `Against base`

`Against base` reviews the current checkout against a selected local ref, such
as `main`, `origin/main`, or another branch that already exists locally. It is
for branch-style review: "what would this checkout contribute relative to the
base?"

The base ref is resolved locally. inline-chat uses the merge base between the
selected ref and `HEAD` when possible, then parses a diff from that base commit
to the current working tree:

```bash
git diff <merge-base-or-base-ref> --no-ext-diff --unified=4 --diff-filter=ACMRT --
```

It includes:

- committed changes on the current branch since the selected base;
- tracked staged or unstaged local edits on top of those commits;
- staged new files;
- renamed, copied, modified, and type-changed files.

It does not include:

- untracked files that have not been staged with `git add`;
- deleted files, because the current diff filter excludes `D`;
- remote branches that are not already present as local remote-tracking refs.

Branch search lists local branches only. Existing remote-tracking refs such as
`origin/main` can be entered manually if already present locally, but inline-chat
does not list, query, or fetch remote branches.

If the selected base is the current branch itself, for example reviewing
`Against main` while `HEAD` is also `main`, the diff is empty unless there are
tracked local edits after the latest commit.

### `Commit`

`Commit` reviews one selected commit. It is for looking at changes that are
already committed, including an initial commit that cannot appear in
`Working tree` after it has been committed.

The review diff is equivalent to:

```bash
git show --format= --no-ext-diff --unified=4 --diff-filter=ACMRT <commit> --
```

It includes:

- files changed by that specific commit;
- added files from an initial commit;
- renamed, copied, modified, and type-changed files.

It does not include:

- later commits on the same branch;
- staged or unstaged working-tree edits;
- untracked files;
- deleted files, because the current diff filter excludes `D`.

When browsing a file in this mode, inline-chat reads the file content from the
selected commit, so comments are anchored to that committed snapshot rather than
to the current working tree.

Inline comments include a normalized review target and `reviewKey`, so Codex can
distinguish a working-tree comment from a base-branch or commit review comment.
The UI and API filter comments to the active session.

Review sessions are the hard isolation boundary for repeated reviews. The
`reviewKey` still records the code target and is used to detect outdated
comments, but comments from another session are not shown in the active session.

When the selected base ref or working-tree HEAD changes, comments from the same
review scope are still shown in the comments panel and marked `outdated`. A
comment is also marked `outdated` when its original line text can no longer be
found in the current diff.

## Agent interaction skill

The draft skill for agent/comment interaction is stored at
`skills/inline-chat-agent-review/SKILL.md`. It defines how an agent should:

- read pending inline comments;
- distinguish human-review questions from agent-fix tasks;
- reply in the original comment thread;
- avoid editing another person's reviewed code unless explicitly authorized;
- modify code, validate, and reply in agent-directed review mode while leaving
  comments open for user confirmation.
