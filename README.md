# inline-talk

Local pre-commit code review surface for Codex workflows.

## MVP

- Local Web UI for browsing repo files and adding inline comments.
- Repo-local comment storage at `.inline-review/comments.jsonl`.
- CLI for Codex to list, inspect, reply to, and resolve comments.

## Run

```bash
npm start
```

Then open the URL printed by the server.

## CLI

```bash
node ./bin/inline-talk.js comments list --open --json
node ./bin/inline-talk.js comments show <comment-id> --json
node ./bin/inline-talk.js comments reply <comment-id> --body "Fixed in the working tree."
node ./bin/inline-talk.js comments resolve <comment-id>
```

Comments are stored inside the reviewed repository, so Codex can read and update
them before code is pushed to a remote review system.
