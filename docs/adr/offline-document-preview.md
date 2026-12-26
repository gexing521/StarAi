# ADR: Preview local chat documents in the host file tab

- Status: Accepted (amends ADR 0241)
- Date: 2026-12-14

## Context

The bundled File Manager edits project files but requires an open project.
The host file tab can already open scratch files and exact external paths,
but its generic preview classifies Office documents as binary. Neither
changing destinations alone nor adding a parser to the plugin covers both
cases. An online viewer would require uploading user documents.

## Decision

After normal reference resolution, route local Office and PDF clicks to the
host file tab. It also handles delimited text and Markdown without a project.
Keep explicit destinations, editable project text and remote routing intact.

Use a separate, bounded main-window IPC read under the existing file rules
(including ADR 0339). Do not expose document bytes via the generic preview,
plugins, MCP or remote hosts. Parse Office containers and tables in a disposable
worker and render structured data, not document-provided HTML. Use a separate
local PDF.js worker with packaged character maps and fonts for canvas pages.

## Consequences

Preview works offline without a plugin or installed office suite. The desktop
ships additional parser code and PDF resources. Office previews trade exact
layout and recalculation for bounded read-only content. The user can explicitly
open the file in the associated application. For an extensionless document
attachment, open a fresh typed copy so edits cannot alter content-addressed
storage; these copies consume disk space and may contain user edits.

## Amendment 2026-12-26 — large previews and local media

The previous whole-file ceiling protected IPC memory. It also prevented
seeking in a long recording and opening a small document embedded in a large
file. Retain the small-file paths and give the desktop main window a separate
revision-checked range reader. Use bounded text pages, PDF.js ranges and an
Office worker with a single-document MessagePort. Preserve limits on expanded
XML, tables and decoded pixels. Read-only paging does not increase write,
attachment, remote or provider limits.

Use opaque, seekable media URLs instead of embedding a recording in an IPC
message. Passive chat references stay inside managed roots. Explicit file
navigation retains the existing external-file policy. Each File Manager
partition registers a separate handler before page load. Its tokens are
created only after the plugin's normal read checks, use the plugin's own
workspace and range permissions, and expire when the page is destroyed.
No plugin receives a route to the desktop's scratch or external-file handler.

This adds a file revision check and repeat range calls. It avoids loading
every byte to start playback. A changed file may require reopening. Actual
playback still depends on the platform decoder.
