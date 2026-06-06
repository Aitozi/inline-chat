# inline-chat

Local pre-commit code review surface for Codex workflows.

## MVP

- Local Web UI for browsing repo files and adding inline comments.
- GitHub-style file tree and code review surface.
- Lightweight syntax highlighting for common source files.
- Review modes for the working tree, changes against a base branch, or one commit.
- Git-local comment storage at `.git/inline-chat/comments.jsonl`.
- CLI for Codex to list, inspect, reply to, and resolve comments.

## Run

```bash
npm start
```

Then open `http://localhost:48231/`, enter a local git repository directory,
and open the generated review page. One inline-chat service can review multiple
repositories by opening different URLs with `?repo=<repo-root>`.

## CLI

```bash
node ./bin/inline-chat.js comments list --open --json
node ./bin/inline-chat.js comments watch --json --repo /path/to/repo
node ./bin/inline-chat.js comments show <comment-id> --json
node ./bin/inline-chat.js comments reply <comment-id> --body "Fixed in the working tree."
node ./bin/inline-chat.js comments resolve <comment-id>
node ./bin/inline-chat.js stop --port 48231
node ./bin/inline-chat.js url --repo /path/to/repo --port 48231
```

Comments are stored inside the reviewed repository's git directory, so Codex can
read and update them before code is pushed to a remote review system without
adding generated review state to the working tree.

## Review modes

- `Working tree`: browse the current repository files.
- `Against base`: show files changed against a selected local ref. Branch
  search lists local branches only. Existing remote-tracking refs such as
  `origin/main` can be entered manually if already present locally, but
  inline-chat does not list, query, or fetch remote branches.
- `Commit`: show the file snapshot from one selected commit.

Inline comments include the active review target, so Codex can distinguish a
working-tree comment from a base-branch or commit review comment.
