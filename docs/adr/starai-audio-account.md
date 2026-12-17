# ADR: Native StarAI Audio through the Studio account

- Status: Accepted
- Date: 2026-12-17

## Context

Requiring installation or a separate API key for first-party audio makes it harder to use than video. Creating a key on the user's behalf would also leave a credential behind after logout.

## Decision

Register `GenerateAudio` next to `GenerateVideo`. The Host authorizes the call before Electron Main handles it. Main binds a call to the active account and session, sends credentials only to fixed first-party HTTPS Studio paths, rejects redirects and checks the login again before returning files. Voice discovery, previews and recovery are separate read-only operations. Paid generation requires explicit cost approval and `confirm: true`; this argument is not an independent permission grant. The server restricts submission to the audio group and bills the wallet.

A stable request ID derived from session and tool-call identity allows read-only recovery after a lost response. Never retry a paid POST automatically. Download by generation ID and index, not by URLs supplied in a response. Use the session scratch directory, size limits and the local media protocol; discard incomplete batches.

## Consequences

Deploy the compatible Studio service before the desktop release. Do not install a market entry, change saved MCP records or pass the login to an MCP transport. Third-party `/v1/mcp/audio` clients continue to use their own credentials. Scratch files are temporary; users should save results they want to keep.
