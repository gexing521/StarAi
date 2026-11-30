# ADR: Disk-backed composer files are live references

- Status: Accepted
- Date: 2026-11-13
- Related: composer-pasted-directory-references, issue #2314, issue #2529

## Context

Copying disk-backed clipboard files into session scratch eagerly allocates and transfers
their full contents, and the transfer bound prevents attaching a large file even when the
task needs only a bounded read.

Image files are different: screenshot tools such as PixPin place a temporary image file
rather than a bitmap on the clipboard. Referencing that file sent the model only a path, so
vision models could not see the image, and the temporary file may be gone before an agent
reads it or a transcript is replayed (issue #2529).

## Decision

The Composer uses the same live source reference for files selected with the
picker, dropped from a file manager, or pasted from the native clipboard.
Main validates the operating system selection and stores the canonical path
under an opaque reference id. The record belongs to the local project or,
for a local session without a project, to that one session. Metadata-only
references retain the file's name, path and size. Tools need their normal
permissions to read or edit the file.

Eligible raster images also use the source while composing. At send time the
existing image-attachment pipeline saves the vision input for historical
replay. Screenshots supplied as bytes and known temporary screenshot files
continue to use session scratch. Moving or deleting an ordinary source
before sending makes it unavailable. A temporary clipboard image staged at
paste time survives removal of its source.

## Consequences

- Original folder paths and filenames reach the agent for jobs such as
  creating a video next to its audio source.
- Disk references avoid transferring a large file merely to attach it. Existing
  count and byte limits apply to selection and image admission respectively.
- Project references support recall in another local session of that project.
  Projectless references stay scoped to their originating session.

## Alternatives

- Keep eager scratch materialization: the transfer bound still refuses large files.
- Reference image files too and let the agent read them: vision models receive only a path,
  and temporary screenshot files can disappear before they are read (issue #2529).
