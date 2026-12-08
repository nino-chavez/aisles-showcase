---
adr: 0024
status: Accepted
owner_selected: 2026-10-10
accepted: 2026-10-10
date: 2026-10-10
serves: [operator/JOB-1, merchant-lead/JOB-1]
---

# ADR-0024 — Console records early refusals privately and shows only authorized store summaries

## Decision

*Decided — ADR-0024.* Record authenticated Console requests refused before a valid Core command in a private Console journal. Show a safe Activity summary only when the request had verified access to the same store and the reader still has current access. Foreign-store and withdrawn-access attempts remain private.

This adds the missing early-refusal contract to ADR-0018 O7 and AC-14.7. It grants no store mutation authority and does not change Core's valid control context, existing Core audit, or the narrow final-Close role-refusal receipt.

## Context

*Verified local source; production acceptance remains open.* Console refuses malformed commands before Core admission, and the authentication hook rejects foreign-store and withdrawn-membership requests before routing. Close also has a protected evidence lookup that can refuse before Core admission. Those paths have no general durable refusal writer in Console `628bc44448622fbb661e5017948502b866ed216c` (`src/hooks.server.ts:88-132`, `src/lib/server/operator-controls.ts:80-106`).

The final local terminal-boundary evidence records twelve direct-request cells per End and Close run, with eleven missing durable audit observations per run. These are coverage diagnostics, not a release result. Source: Console `docs/reviews/2026-10-10-acceptance/terminal-request-boundaries-parent-verification.json@628bc44448622fbb661e5017948502b866ed216c`.

A malformed array such as `[]` identifies neither End nor Close and supplies no request ID. Core's strict context and command cannot honestly represent it. The existing SQL role-refusal receipt verifies only a current non-principal's valid final-Close request and explicitly records authenticated-RPC provenance rather than HTTP proof (`supabase/migrations/20261009220000_final_close_role_refusal_audit.sql:1-20@628bc44448622fbb661e5017948502b866ed216c`).

## Options considered

*Compared and selected by the owner; see source.*

| Option | Behavior | Tradeoff |
|---|---|---|
| A: private Console journal and safe Activity summaries | Record early refusals privately; current same-store readers receive a filtered summary of authorized attempts | Requires a trusted writer and bounded, protected projection |
| B: private Console journal only | Record the same private evidence; provide no early-refusal rows in Activity | Smaller browser read surface, but ordinary Activity cannot explain those same-store refusals |
| C: a separate Core early-refusal contract | Add an honest identity type that does not assert target-store membership and a separate refusal interface | Changes Core admission, routing and its pinned archive for evidence that originates in Console |

## Why

*Decided — ADR-0024, owner-selected 2026-10-10.* A keeps denied access auditable while giving current store readers useful evidence of same-store refusals. B leaves that reading job incomplete. C is possible without fabricated commands, but expands the Core boundary unnecessarily for this repair.

The vendor baseline is a database function with restricted grants and a server-only privileged capability where required. Supabase documents [function privileges](https://supabase.com/docs/guides/database/functions) and [server-only API keys](https://supabase.com/docs/guides/getting-started/api-keys). Follow that baseline. The internal reference is Console's existing private-function/grant pattern in `20261009220000_final_close_role_refusal_audit.sql`; the existing server-only service-role client in Rally HQ `src/hooks.server.ts:319-334@54f9c0a0eb9c4bf7cd1aeaba4f4115670c00cba0` is the credential-separation reference.

## Consequences

*Decided — ADR-0024; bounded local implementation and fault proof verified.*

- The private event carries server time and a server-generated event identifier. Actor and session come from verified Auth identity with a live-session check. A denial writer has no right to execute the protected action for that actor.
- Record only bounded event metadata and refusal classification. Never record raw bodies, tokens, cookies, report/review/run identifiers, snapshots, or foreign-store protected data. An attempted target is untrusted input, never proof of store existence or granted membership.
- Missing or invalid action/request identifiers remain absent. An array payload is a refused controls request, not an invented terminal action. A server event identifier is distinct from any valid caller request ID.
- Provenance names the actual source. A caller-accessible authenticated RPC does not prove an HTTP event. A writer claiming Console HTTP provenance needs a server-only capability, with direct anonymous/authenticated forgery tests.
- Stable event identity permits audit-write reconciliation without changing the original actor, session or source. It does not authorize retrying a protected action after access withdrawal. Existing Core refusals are not duplicated as Console events.
- Admission holds the membership and live-session rows through each SQL operation. Merchant admission also holds the existing identity-revision lock and verification rows. A withdrawal that wins first denies the direct reader and leaves writer visibility private; an expired session refuses the writer. Raw journal reads remain service/administrative only. No new browser role gains private reads. A separately authorized, bounded projection returns only safe fields for requests that had verified same-store access. Recheck current reader membership before and after reading. Private session evidence never reaches Activity.
- Only a definitive authority denial is recorded as `store_authority_refused`. A timeout, failed read or malformed authority response stays an availability error, not a permanent denial claim. Foreign-store and withdrawn-access events stay private even if that actor later regains access. Missing Activity data is not evidence that no refusal occurred.
- SQL and Core row identities remain distinct. A Console row must not masquerade as `operator.history`, reuse a Core sequence identity, or invent a source/target snapshot.
- Body consumption and audit persistence have absolute deadlines. Activity failures identify the failed component and attempted time, without showing stale rows. The safe event reference remains visible for reconciliation; a raw account UUID is labeled Actor ID. Audit failure leaves the request refused and the unaudited outcome explicit. It does not fabricate a saved receipt or pass acceptance.

The bounded repair targets the existing authenticated local cases, concurrent SQL authority withdrawal, stalled/aborted body reads and truthful Activity failure states. Unauthenticated request policy and audit retention remain production questions owned by the project owner. This decision adds no automatic cleanup. Hosted migration, trusted writer provisioning, operational limits, browser-clearing proof under AC-14.12 and human acceptance remain separate release gates.

## What would change this

*Open to evidence.* An accepted requirement to keep all refusal storage inside Core favors C. A decision to hide all early refusals from ordinary Activity favors B. A demonstrated privacy leak or unverifiable writer blocks the chosen implementation until fixed.

## Acceptance and review

*Decided — ADR-0024; independent review completed 2026-10-10.* The owner selected A and authorized recording the contract and dispatching its bounded repair. One broad non-Claude review found four bounded corrections. The single focused corrective review verified all four against the source, real local SQL race receipts and rendered desktop/phone frames.

The Console parent verification records the joined End and Close evidence, source hashes, actual database-function and grant checks, negative controls, and the independent review results in `docs/reviews/2026-10-10-acceptance/refusal-audit-parent-verification.json@ca0c2b647f4fec96b46550c7011bd2a2fa83491f`. All data is synthetic. Accepting this design and bounded local repair does not establish hosted wiring, production acceptance, browser clearing or release readiness.
