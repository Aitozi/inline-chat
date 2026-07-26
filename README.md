# inline-chat

Local pre-commit code review surface for Codex workflows.

![MIT licensed](https://img.shields.io/badge/license-MIT-17211e)
![Node 20+](https://img.shields.io/badge/node-%3E%3D20-55d894)

inline-chat keeps code review close to the working tree: browse a local diff,
leave line-level questions or tasks, and continue the conversation with Codex
without publishing repository contents to a remote review system.

The product website is available as a static page in [`website/`](website/).
Preview it locally with:

```bash
python3 -m http.server 4173 --directory website
```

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

## Architecture

```mermaid
flowchart LR
  CLI["CLI\nbin/inline-chat.js"] --> Server["Node server\nserver/index.js"]
  SwiftApp["Native macOS app\nSwift + AppKit + WKWebView"] --> AppServer["Private app-server\nnode bin/inline-chat.js app-server"]
  AppServer --> Server
  Server --> WebUI["Review UI\npublic/index.html + public/app.js"]
  SwiftApp --> WebUI
  WebUI --> CommentAPI["Comment/session APIs"]
  CommentAPI --> Store["Git-local storage\n.git/inline-chat/"]
  CommentAPI --> Git["Git diff/file access\nsrc/git.js"]
  CommentAPI --> Codex["Codex notifier\nsrc/codex-notifier.js"]
```

## Run

```bash
npm install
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

If `serve` finds an existing inline-chat service on the requested port, it
prints the repo-specific review URL for that shared service instead of starting
a second process.

## Native macOS app

inline-chat can also run as a local native macOS desktop app. The Swift/AppKit
shell starts the same Node server on a private localhost port and opens the
existing review UI in a `WKWebView`; no Electron runtime is used.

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

To build an unsigned drag-to-install `.dmg` for the current Mac:

```bash
npm run app:release
```

The packaged app is written under `dist/mac-<arch>/inline-chat.app`. The native
shell bundles the JavaScript runtime files under
`Contents/Resources/InlineChat/`, including a Node executable and runtime
dependencies, so the target Mac does not need Node.js installed separately. The
app stores review sessions and comments in the selected repository's
`.git/inline-chat/` directory, the same as the CLI and browser service.

## Releases

Pushing a version tag runs `.github/workflows/release.yml`. GitHub Actions builds
separate Apple silicon and Intel disk images, runs the test suite, creates
SHA-256 checksum files, and publishes a GitHub Release.

The tag must match the version in `package.json`:

```bash
# package.json is already at 0.1.0 for the first release.
npm test
git push origin main
git tag v0.1.0
git push origin v0.1.0
```

For a later patch release, run `npm version patch --no-git-tag-version`, commit
the updated `package.json` and `package-lock.json`, push `main`, and then push
the matching tag.

These release artifacts are unsigned. Public distribution without a Gatekeeper
warning additionally requires an Apple Developer Program membership, a
Developer ID Application certificate, hardened-runtime signing, and Apple
notarization.

The native shell source lives in `macos/Sources/App.swift`. A Burrow-style
`macos/project.yml` is included for XcodeGen users, but the default
`npm run app:pack` path builds with `swiftc` directly so local packaging does not
require XcodeGen.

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

## Contributing and security

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before
opening a pull request. Please report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).

inline-chat is released under the [MIT License](LICENSE). Codex is a product of
OpenAI; this project is not affiliated with or endorsed by OpenAI.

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
