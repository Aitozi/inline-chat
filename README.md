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
npm start
```

Then open `http://localhost:48231/`, enter a local git repository directory,
and open the generated review page. One inline-chat service can review multiple
repositories by opening different URLs with `?repo=<repo-root>`.

## CLI

```bash
node ./bin/inline-chat.js comments list --open --json --session <session-id>
node ./bin/inline-chat.js comments watch --json --session <session-id> --repo /path/to/repo
node ./bin/inline-chat.js comments migrate --repo /path/to/repo
node ./bin/inline-chat.js comments show <comment-id> --json
node ./bin/inline-chat.js comments create --file <path> --line <n> --body "Why is this needed?" --intent question --session <session-id>
node ./bin/inline-chat.js comments reply <comment-id> --body "Fixed in the working tree."
node ./bin/inline-chat.js comments update <comment-id> --body "Corrected reply text."
node ./bin/inline-chat.js comments resolve <comment-id>
node ./bin/inline-chat.js comments delete <comment-id>
node ./bin/inline-chat.js stop --port 48231
node ./bin/inline-chat.js url --repo /path/to/repo --port 48231
```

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

- `Working tree`: browse the current repository files.
- `Against base`: show files changed against a selected local ref. Branch
  search lists local branches only. Existing remote-tracking refs such as
  `origin/main` can be entered manually if already present locally, but
  inline-chat does not list, query, or fetch remote branches.
- `Commit`: show the file snapshot from one selected commit.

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
