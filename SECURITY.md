# Security policy

## Supported versions

Security fixes are applied to the latest release and the `main` branch.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository. Do not
open a public issue for a vulnerability that could expose local source code,
repository paths, credentials, or arbitrary files.

inline-chat is a local developer tool that reads repositories selected by the
user and binds its HTTP server to `127.0.0.1`. Reports involving file access,
repository boundary checks, command execution, or browser-to-localhost attacks
are especially valuable.

Include a minimal reproduction, affected version or commit, and impact. Remove
unrelated private code and credentials from all attachments.
