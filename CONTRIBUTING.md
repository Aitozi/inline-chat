# Contributing to inline-chat

Thanks for helping improve local code review.

## Development setup

Requirements:

- Node.js 20 or newer
- Git
- macOS and Swift only when working on the native app

Install dependencies and start the local service:

```bash
npm install
npm start -- --repo /path/to/repository
```

Run the validation suite before opening a pull request:

```bash
npm test
```

## Pull requests

- Keep changes focused and explain the user-facing behavior.
- Add or update tests for behavior changes.
- Do not commit repository review data from `.git/inline-chat/`.
- Do not include secrets, personal paths, private registry URLs, or generated
  application bundles.
- Include screenshots for visible UI changes.

## Reporting bugs

Open a GitHub issue with reproduction steps, expected behavior, actual behavior,
your operating system, and Node.js version. Remove private repository paths and
source code from logs before sharing them.
