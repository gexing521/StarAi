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
