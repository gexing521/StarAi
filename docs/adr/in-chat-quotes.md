# ADR: In-chat quotes as inert prompt attachments

- Status: Accepted; amends only the quote portion of ADR 0268
- Date: 2026-12-19
- Related: ADR 0024, ADR 0101, ADR 0172, ADR 0268

## Context

A follow-up often concerns a sentence or a particular image. Replacing the
editor with a Markdown blockquote loses the working draft and makes old
commands, paths and mentions indistinguishable from the new request. A
second conversation or a persistent DOM anchor is unnecessary.

## Decision

Snapshot a single message body or a selection confined to the body at menu
open. Deliver the snapshot to the mounted composer for that session. Keep
references in the existing versioned draft and queue, outside the editable
text. Do not add a second draft owner, fork, annotation or side chat.

Use the existing attachment envelope with `kind: "quote"`, an empty path/ref
and literal `text`. Main checks the shape and a combined limit of 65,536
UTF-16 code units before attachment resolution. The immutable excerpt is not
a file or session reference. The runtime and group employee projector add
escaped context blocks after parsing the question and locating inline images.
Do not use the excerpt for routing, permission grants or local lookups.
This separation protects application dispatch, not against every possible
model interpretation of untrusted text.

Image references keep the existing image kind and capability checks. A draft
and queue flag keeps their thumbnails out of the editor; the durable message
needs only the normal content-addressed attachment. The same image limits,
vision checks, fallback and history budgets apply. Transient previews are
never the serialized source. Unsupported sessions have no quote entry.

## Consequences

The Host already round-trips attachment kinds and text in message blocks and
queue JSON. No schema migration, new channel, or history rewrite is needed.
Existing messages are unchanged. Older clients do not understand the new
text kind and may omit it when replaying a send; finish queued follow-ups in
a quote-aware build. Snapshots stay readable after edits to the source but
are not live links. Removing a draft quote never edits an earlier message.
