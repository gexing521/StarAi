# ADR: Employee job scope and group stage ceilings

- Status: Accepted
- Date: 2026-12-18

## Context

A broad employee preset used to let a coordinator implement the entire request. Prompt-only boundaries were insufficient; per-person exceptions would not apply to renamed, imported or new employees.

## Decision

The group scheduler marks an opening handoff brief and carries the optional bit in existing route metadata. This distinguishes a resumed worker from an opening speaker without changing the database schema. Old first-round multi-stage handoffs are conservatively read-only when regenerated. Main intersects job, stage and existing tool grants and checks dispatch before queuing. Host permissions still apply. Direct chat shares professional scope instructions but retains its existing tool policy.

Matching configured titles avoids rewriting existing profiles. Unknown titles default to read-only in groups. Language matching is a routing aid, not a proof of semantic authorship; ambiguous or compound requests rely on professional instructions. A team without an engineering member cannot use a general shell for production. It needs a suitably authorized specialist rather than a privileged coordinator.

## Directed handoffs and decision ownership

Resuming every question at its author can send confirmed implementation work back to a designer. Main binds the proposed recipient to the settled question in optional route metadata and validates it against the live roster when the user answers. Legacy rows can still use the final question. A rejected cross-job write ends the tool loop locally rather than asking the model to diagnose a policy decision. The next specialist receives neither the denied payload nor additional permissions.

Explicit addressing, decisions and job boundaries stay local. For unresolved stages, final handoff reviews and Smart discussion, a tool-free Flash decision can avoid unnecessary replies. Select the authorized high-concurrency grant separately from worker defaults, never persist its account route and keep fresh-member fallback available. A model can suggest an eligible owner or closure, not authorize a tool or override a pending question.

## Supervised handoff checkpoints

Peer-selected owners used to terminate a relay even when the visible brief still had work. Review the settled stage rather than asking another model only when no name was supplied. This costs a bounded tool-free decision, but keeps the execution plan separate from conversational suggestions. A structured decision can populate the existing dependency board; the local scheduler alone admits work and checks files. The v36 Host ledger preserves paused progress and waiting owners without becoming a background job queue.

Keep transport recovery inside the same employee turn and share a one-recovery allowance with missing-output repair. Never replay a dispatched employee turn. A stopped, superseded or budget-limited run cannot be restarted by a late decision. A definitive user question takes precedence over the supervisor.

## Manual relay cues and failed-tail retries

In Handoff, treating a bare name as an exclusive task and regenerating a failed
tail as a single rewrite both bypassed stage supervision. A bare single mention
or a short continuation cue selects the first worker. Give the tool-free
supervisor bounded evidence from the preceding goal and its manual follow-ups;
this evidence is neither a grant nor an instruction to replay past work.
Without a usable decision, only Standard mode may follow an explicit final
baton to a fresh worker; continuous supervision must pause for review.

A single mention on a concrete Handoff task sets the first worker, not
an exclusive audience. Unlike a bare cue, the current task is the goal:
only a deliberate handoff can expand it. Do not turn a denied tool request
into a transfer, reopen old work, infer approval or weaken job boundaries.
Keep explicit audience restrictions, pending transfer decisions, new user
questions and multiple or unresolved recipients local. Checkpoint speaker
starts as well as settlements so a long-running successor does not look idle.

Only an explicit retry of the latest failed cue reply can rejoin the normal
loop. Replace that first row in place; do not append a second user message,
recreate a previous plan or run an already successful stage. A stopped or
failed rewrite preserves the original. Historical edits and completed replies
never start peers. This reuses the live run's budgets, cancellation and tool
guards without scheduling durable work on startup.

If a budget runs out before a required review, keep the delivery ID,
advisory recipient, supervision state and tool guards in the v36 run
ledger. Hydration restores an offer, not a running job. Continue validates
the request, routing configuration and tail before reviewing. A pending
decision may outlive the last speaker slot without adding a new slot.

## Evidence for a user wait

An eligible reporter alone did not establish a user dependency: the model
could turn an internal decision into a request for approval. Check the
reporter's settled text for an actual request or a dependency on the
reader's input. Direct questions and structured questions still stop the
round before supervision. An unsupported wait gets at most one metered
correction. Retain a required review across pauses if it fails, rather than
following a local suggestion or treating silence as permission.

Build the prompt, allowed wait owners and response check from the same
settled reporting round. Label evidence by round. Pending release permission
is neither authorization nor a reason to stop unrelated internal work. If
the remaining work cannot be assigned safely, report a block rather than
inventing a question or treating a read-only reviewer as a producer.
Record only goal presence, candidate and reviewer counts and wait eligibility
alongside the decision outcome. Do not record messages or provider replies.

Reopening a legacy pass and finding the goal for a new plain `continue`
are different checks. If a completed modern handoff cannot be reopened,
retain the bounded preceding untargeted goal for supervision without
importing earlier attempts. Compare production requests against delivery,
not just the opening brief. This context does not authorize an Edit, and
the Continue control still reviews its bound delivery rather than starting
a new request.

Old supervisor waits lack a resume cursor. Project a review offer only for
an intact sequential pass with a clear internal transfer, no apparent
approval, and the original effect guards. Keep this projection in memory;
on Continue recheck the ledger, goal, reporter, roster and deliveries before
using the existing review path. This intentionally leaves ambiguous waits
alone. It needs no migration and makes no model calls on startup.

## Review failure is not completion

When a cue has a goal but no transfer line, a missing decision used to
silently exhaust the round. Offer the supervisor the eligible actions and
distinguish internal dependencies from user approvals. Accept a unique,
exact roster handle only within the same eligibility constraints as an ID.
Allow one metered, tool-free correction for an invalid structured answer at
this checkpoint. Never echo the rejected text or promote it to a task. Log
only categorical diagnostics, not bodies, identities or tool calls.

If no decision is usable at a required checkpoint, offer Continue instead
of treating a failed review as completion. A standalone `resume handoff`
can also reopen the immediately preceding completed single-mention cue or
a legacy sequential pass that stopped at the old roster limit with a clear
return suggestion. Require a matching complete roster, original goal and no
pending question. Count just that pass as heard; start with a decision, not
another opening brief. No command authorizes tools or answers a question.

## Roster coverage is not completion

Previously the last speaker exhausted both the schedule and the set of new
workers. That bypassed the decision even if new evidence needed the lead's
attention. Review the final delivery even with no candidates. An older
speaker-list response can choose a fresh owner but cannot exempt the next
delivery from review or send work back to a previous contributor.

In an ordinary relay, a structured supervisor assignment may bring back a
successful earlier contributor once to review new peer evidence. Exclude
the reporter, unsuccessful contributors and spent reviewers. Mark the
return in route metadata so the review ceiling survives regeneration.
This permits an internal decision, not another production attempt. Budget
for at most two turns per active member (one for a solo member), subject to
the separate run limits. A board still owns its dependency schedule.

## Continuous handoff is the default schedule, not a tool grant

Counting speakers does not establish delivery. A four-member relay can
exhaust all eight ordinary turns while a correction is outstanding. Default
Handoff to continuous supervision. A missing `continuousHandoff` with no
speaker budget or the historic default of 12 opts into this default; older
clients did not distinguish an explicit 12 from their stock setting. Preserve
non-default ceilings, explicit false and all token budgets. Malformed switches
stay bounded. Keep the preference across mode changes, but activate it only
in Handoff. No database rewrite or automatic restart is needed. Read actual
run totals from the run snapshot in group info, not from the next request's
settings. Do not serialize an infinite budget. Review successful
deliveries against the goal with a bounded evidence window. A structured
decision can return a successful peer other than the reporter more than
once. Retain board dependencies and output checks; after a settled plan
the coordinator's summary is evidence, not a reason to restart the board.

The trade-off is additional model spend. Stop, token ceilings, user
questions and grants take precedence. Missing decisions and repeated
reports pause on the same delivery. Restore the offer, not execution,
using the existing v36 ledger and physical transcript page cursors.
The switch does not invalidate a paused ordinary pass. Changing the
roster or replacing the request or its tail invalidates the offer.

Returns are read-only by default. For an explicit user change request a
validated supervisor assignment may narrow a worker's existing Edit grant
to one reported project file. Require a successful matching Read in this
turn before each exact replacement. No general writes, shell, media or
expanded role. Do not persist the live assignment as authority. Rewrites
fall back to review; keep effect fingerprints across explicit recovery.

## Review nodes are not production grants

A lead can inspect upstream work before an explicitly scheduled correction.
Rejecting the whole graph for a lead review lost legitimate dependencies;
deleting the node either orphaned its dependents or bypassed a checkpoint.
Keep `kind: review` in the board and carry the existing read-only route marker
per reviewer, including regeneration. Internal approval never answers a user
question. Feedback is a message, not a file. Missing or blocked decisions do
not unlock dependent production. An approved terminal lead review covering
the entire graph replaces the redundant summary. Persist optional fields in
the existing v36 snapshot; missing kinds in old snapshots remain work.

Build both suggested actions and admission checks from the same phase. A
JSON object is only syntax. On rejection, give the supervisor a local code
and field position, never an echoed response. Two structural plan failures
in a fresh continuous brief may allow one metered choice among fresh peers
or blocking. Never simplify an existing board, a rejected wait, a permission
question, an interruption or a revision. Stop and token limits take priority.
For explicit file delivery, probe only project-contained task outputs and
verified tool receipts; never use prose as an authorization to inspect files.

## Remaining production is a new board, not an upgraded review

Continuous production can outlive the first pass through the roster. A
free-form return remains read-only and cannot feed another free-form
review without intervening work. For a live production request the
supervisor may instead schedule the outstanding files on one validated
dependency board, keeping the original brief owner as lead. This is not
available for historical cues, pending questions, interrupted attempts,
fixed schedules or an existing board. A blocked production relay keeps
its delivery checkpoint instead of discarding it as a failed send.

For continuous boards, compare declared file versions before and after
each batch. Unchanged files, directories and empty outputs cannot unlock
dependent work. The check is evidence of change, not a content audit.
Keep the same role, payment, tool and dependency checks as an opening plan.

## Consequences

A group may pause when no eligible specialist can perform the next step.
Keeping that limit across retries prevents a review from silently gaining
production privileges. Additional supervision consumes the run's token budget.
