---
name: inline-chat-agent-review
description: Use when handling inline-chat local review comments through an agent: inspect comments, decide whether they are human-review questions or agent-directed code-change tasks, reply in the original thread, and only modify code when the active workflow authorizes it.
---

# Inline Chat Agent Review

Use this skill when Codex or another agent is asked to process inline-chat
comments stored in a local repository.

## Comment Source

Comments live in the reviewed repository:

```text
.git/inline-chat/comments.jsonl
```

Prefer the project CLI:

```bash
node /Users/bytedance/Documents/inline-talk/bin/inline-chat.js comments list --open --json --repo <repo>
node /Users/bytedance/Documents/inline-talk/bin/inline-chat.js comments show <id> --json --repo <repo>
node /Users/bytedance/Documents/inline-talk/bin/inline-chat.js comments reply <id> --body "<markdown>" --repo <repo>
node /Users/bytedance/Documents/inline-talk/bin/inline-chat.js comments update <id> --body "<markdown>" --repo <repo>
node /Users/bytedance/Documents/inline-talk/bin/inline-chat.js comments resolve <id> --repo <repo>
node /Users/bytedance/Documents/inline-talk/bin/inline-chat.js comments delete <id> --repo <repo>
```

## Choose The Workflow

Classify the active task before acting:

- `human-review`: the user is reviewing someone else's code and comments are
  questions, concerns, or review notes.
- `agent-fix`: the user is reviewing AI-generated changes and comments are
  instructions for the agent to update code.

If the user did not explicitly ask for code changes, default to `human-review`.

Also inspect each comment's `intent`:

- `question`: the user expects an explanation or answer.
- `task`: the user is giving Codex a requested action.

Only `agent-fix` plus `task` authorizes code edits. In every other combination,
reply in the thread without modifying code unless the user explicitly asks.

Do not delete comments unless the user explicitly asks to delete a comment.

## Human Review Rules

In `human-review` mode:

1. Read each comment and the surrounding code.
2. Reply with the explanation, risk, or suggested follow-up.
3. Do not edit the reviewed code.
4. Do not resolve comments unless the user explicitly asks.

This mode is for understanding and discussing another person's changes.

## Agent Fix Rules

In `agent-fix` mode:

1. Read the comment, file, current diff, and nearby tests.
2. Modify only the code needed to satisfy the comment.
3. Run focused validation when available.
4. Reply with what changed and what validation ran.
5. Do not resolve the comment by default. Leave it open for the user to confirm
   and resolve manually, unless the user explicitly asks the agent to resolve it.

If a comment is ambiguous, reply with the concrete blocker instead of guessing.

## Reply Format

Use the inline-chat safe Markdown subset:

- First sentence: direct answer or change summary.
- Use numbered lists for steps or reasoning.
- Wrap identifiers, methods, fields, and paths in backticks.
- Use fenced code blocks for multi-line code.
- Do not use HTML, tables, images, or headings.
- Keep normal replies to 3-8 lines.

Example:

```markdown
这里不需要改代码，`fixedEntries` 是调用方直接传入的 partition entries。

1. 普通路径从 `PartitionMetaHandler` 计算 entries。
2. `commitPartitionEntries` 通过 `fromEntries(partitionEntries)` 固定传入 entries。
3. 所以这里表示直接提交的 partition metadata 输入。
```

## Bridge Prompt Template

When a bridge sends a comment to an agent thread, include:

```text
Repo: <absolute repo path>
Workflow: human-review | agent-fix
Review target: <mode/base/commit/range>
Comment id: <id>
Comment intent: question | task

Please inspect this inline-chat comment, follow the workflow rules, and reply
through the inline-chat CLI. Modify code only in agent-fix mode.
```
