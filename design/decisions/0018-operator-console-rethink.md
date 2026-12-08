---
adr: 0018
status: Accepted
accepted: 2026-10-06
date: 2026-10-02
serves: [operator/JOB-1, operator/JOB-2, operator/JOB-3, merchant-lead/JOB-1, merchant-lead/JOB-2]
serves_as:
  operator: decider
  merchant-lead: beneficiary
---

# ADR-0018 — The operator console is rethought as a store-scoped application; its existing pages become evidence inside it

## Decision
Declare `design_intent: rethink` for the console as a whole application: navigation, store scope, live state and every operator action. Keep the four accepted pages (draft review, preview and explain, reports, sessions and trace) and their selected directions (ADR-0014, ADR-0015, ADR-0017); they are refit to sit inside the new application, not redesigned.

## Context — observed 2026-10-02
- The owner, 2026-10-02: the operator side "does not feel like a real application and feels like it's just content on a slide" (`research/sources/2026-10-02-operator-direction.md`).
- A blind cold review of the rendered console reached the same verdict independently: rethink the whole, refit the pages (`apps/aisles/aisles-console/docs/evidence/screen-reviews/2026-10-02-console-cold-review.md`).
- In code: no navigation shell (`aisles-console/src/routes/+layout.svelte`), the root redirects to a fixture-driven draft page, Publish is permanently disabled, and the `OPERATOR` binding is used only to read the pointer. Every operator action in `aisles-core/src/edge/operator.ts` (publish, rollback, program, zone, launch, stop, mark-read) is reachable only from `aisles-core/scripts/operator.mts`; stopping a zone test is reachable from neither.
- Each page was designed alone, through its own three-concept rethink. No document ever designed the application around them, and no console-wide design intent, design system or `DESIGN.md` exists; each page redeclares its own tokens.
- Aisles has decision documents (docs 01-06, ADRs, personas and jobs) but no BRD, PRD or user stories with screen-level acceptance.

## Options considered
1. **Refit the pages.** Shared tokens, a header and better phone layouts on the current structure.
2. **Rethink the application, keep the pages.** Design the shell, the store home and the actions from the operator's jobs; demote the pages to the evidence behind them.
3. **Leave the console read-only.** Operators act through the CLI; the console stays a reading surface.

## Why
Option 1 is disqualified by the cold review's central finding: the jobs are action- and state-driven, the structure is organized by data type, and restyling cannot create the missing controls or the sense of place. Option 3 contradicts the operator persona (not a developer) and `merchant-lead/JOB-1`, which needs a switch the merchant side can trust. Option 2 keeps four accepted, accessibility-reviewed pages and invests where the gap is.

## Consequences
The rethink runs in this order, adapted from a method used on an earlier project:
1. Experience brief for the operator application: jobs, surface roster, and the object, action and state matrix (store, program, table and draft, zone, zone test, run, session, report, copy approval).
2. A synthetic store fixture and shared scenarios (a draft just compiled; a zone underperforming; switch it off now; a run ready to read), plus two or three information-architecture candidates tested on them.
3. Complete application definition before concepts: BRD, PRD and user stories with stable IDs; a full inventory of pages and interactions with states; journeys in words and visual diagrams. Trace business outcomes → requirements → journeys/pages/actions → Given/When/Then acceptance. Missing services and unresolved permissions remain explicit blockers, not invented product decisions. The owner authorized drafting and dispatch on 2026-10-02; acceptance is separate.
4. Review the definition package independently and bring unresolved decisions to the owner. After acceptance, make three divergent whole-application concepts against the real operator entrypoint in an isolated environment, so they are judged as behavior, not pictures. The owner picks; a selection ADR records the pick, retained ideas and what was left out.
5. Reconcile the definition with the selected concept and freeze the BRD, PRD, stories and inventories before blind validation. The earlier draft does not inherit acceptance from being written first.
6. Build: the store-scoped shell, a live-state home, and actions over `OperatorEntrypoint`, with cold and conformance reviews per the judged-screen pattern. Concept selection and implementation require their own acceptance; this amendment authorizes definition work only.

Evidence limit carried through every step: the operator persona has not been observed (the research initiative (not included), Gaps). Requirements state it as a limit, not a fact.

## What would change this
An observed operator who works happily from the CLI and wants only reading surfaces (reopens Option 3); or the owner deciding the operator role is the developer wearing a second hat, which would shrink the application to a developer tool.


## Sequence amendment — 2026-10-02

*Proposed*, ADR-0018; drafting authorized by the owner. The owner asked whether BRD, PRD, stories, full page/interaction inventories with states, and verbal/visual journeys should precede more screens, then instructed “dispatch the work.” The sequence above now distinguishes a complete pre-concept draft from the post-selection freeze. It does not accept the navigation proposal, close product decisions, or authorize live-store changes. The separate Blueprint amendment chat owns any general methodology/state-machine change.

## O1.1 Principal includes operator powers

*Decided*, the owner, 2026-10-03. At that date this accepted only one permission decision; full acceptance is recorded below on October 6.

A principal may perform every operator action within each store where that person has principal membership. This includes review, publish, rollback, configuration tuning, copy and freedom proposals, and zone-test work. Each action keeps the operator's limits, preconditions and audit requirements. The principal remains one membership role; a second operator grant is not required.

Merchant copy approval and approval of expanded freedom remain separate. Principal membership grants no access to another store. Operators do not gain principal-only program launch or explicit run stop. This choice provides no oversight-only principal role.

The owner selected candidate B from the [three alternatives](../docs/design/operator-application-brief.md#o1-first-decision-may-a-principal-also-operate-a-store) by answering “yes” to the explicit recommendation. The source record preserves the question and answer. Retain A's separation of merchant approval and C's explicit per-store memberships. Leave out C's multiple simultaneous role grants because B supplies the approved powers through the existing one-role membership shape.

At the time of O1.1, switch-resume safeguards, merchant delegation, the remaining action grants, report computation/close (O5), and first-release membership scope remained open. O1.2 and the later delegated decisions below now settle those policy questions. Membership administration must not become an indirect self-approval path. Implementers must enforce the decided capabilities at the authenticated boundary and test both allowed operator actions and denied merchant approvals. No database, service or live permission changed with this decision.

## O1.2 Merchant approval before program resume

*Decided*, the owner, 2026-10-03. At that date this accepted only one resume condition; full acceptance is recorded below on October 6.

When a merchant switches a store's program off, a merchant with current authority for that store must approve turning it back on. Operators and principals may investigate and repair the issue, but their operational powers do not substitute for that approval. This adds a condition to the existing program-on grant; it does not grant new roles permission to resume.

The owner answered “yes” to the explicit question and recommendation. The alternative was to let an agency role turn the program back on without merchant approval. Requiring approval preserves the merchant's control over when the store resumes.

The approval must identify the store and the merchant off action it resolves. A new merchant off action needs new approval. Repeated operator/principal off commands, publishing, rollback, or ending and relaunching a run cannot erase or bypass an outstanding merchant approval requirement. Unknown approval state is not approval. Enforcement and audit must use authenticated identities, rather than a caller-supplied actor label.

Approval and activation are distinct facts. A merchant may explicitly approve and resume in one confirmed operation; if approval is captured separately, it does not itself turn the program on. Resume still needs an active run, the applicable action grant and all ordinary preconditions. Aborted zone tests stay ended. Program off still preserves the measured run.

O1.2 covers the whole-program switch. Individual zone switches, merchant delegation and membership scope were still open at that point; the later delegated decisions below settle them. Durable approval storage, freshness/concurrency, revocation and retry handling, plus enforcement on every activation path including launch, remain implementation work under O7. The approval interface is target behavior, not an implemented endpoint or a settled storage schema.

## Remaining definition decisions accepted by delegation

*Decided*, the owner, 2026-10-03: “go with your recs for all open questions and dispatch all the remaining work.” The source record preserves the scope. The choices below close the current product questions O1–O8; they do not claim services or research are complete. O1.1 and O1.2 remain in force.

| Item | Adopted recommendation | Remaining evidence or delivery |
|---|---|---|
| O1: zone controls | Merchants may switch individual published zones off/current, as O/P may. After merchant zone-off, a merchant for that store must approve restoring that zone. Apply O1.2's store/action binding, unknown-state refusal, anti-bypass and fresh approval after a newer off. Program resume cannot clear a zone hold; zone resume cannot clear a program hold. Agency off alone requires no new merchant approval unless a prior merchant hold remains. | Authenticated enforcement, durable independent program/zone approvals and negative tests. |
| O1: delegation/access | Keep one role per person/store; no impersonation or agency self-approval. Agency principals cannot grant themselves or another agency identity merchant authority through membership administration. Merchant grants require recorded merchant authorization through controlled provisioning. Defer P22/I32 membership-management UI from the first version; retain an explicit access-support route and prohibit self-role changes/removal and removal of the last principal. | Provisioning and membership policy enforcement; a later explicit scope decision for the deferred UI. |
| O1: report/check preparation | O/P may request bounded sample-size calculations and planned report computation. The constrained service computes/stores, with its own identity and existing planned-report limits. M reads reports. P alone launches, explicitly ends and closes program runs. | Service orchestration and actor/role tests; no new browser credentials. |
| O2 | Say a command was accepted when the service acknowledges it. Say an effect was observed only with a fresh pointer plus timestamped storefront observation naming store, host, page, snapshot and coverage. Otherwise say “Not yet observed.” Preserve the existing 60-second target as a target, not a new measured promise. | Observation service and timing/coverage tests; never extrapolate one request to every shopper. |
| O3 | Build expired-copy review → safe compiled draft → review → publish as the first complete service slice. Use one calendar rule everywhere: `reviewBy` is valid through that UTC calendar date and expires at the start of the following UTC date. Changed policy dependencies may invalidate it earlier. | Align structural/runtime eligibility with before/on/after-date tests; deliver durable approval, compile, review and activation services. No pretend Save controls. |
| O4 | Every operation that ends a program run, including stop and final close, aborts all still-running zone tests and removes their active pointer references. Preserve already-terminal tests. Explain the lost zone-test read before confirmation; do not invent a result from terminal status. Target behavior is one coordinated operation, not a mandatory manual off-then-end sequence. Retain the manual recovery route only as a disclosed interim limitation until service support is verified. | Join start/hashes/sample check/result services; verify partial cleanup, retries and end→launch cannot revive tests. |
| O5 | P alone explicitly closes a run after the horizon plus refund window and after reviewing an immutable saved final report for that run. An honest no-estimate report may close it if it states the reason; no estimate is never zero effect. Opening a report is not closing. | Service validates report/run/cutoff, stored receipt, planned-report limits and terminal-state preservation. |
| O6 | Use available exposure and render-delivery diagnostics with dates and coverage. Show engagement unavailable unless a named source exists. No invented conversion loss, automatic causal alert or winner. | Measurement-source evidence remains required for any later engagement capability. |
| O7 | Keep ADR-0010's authenticated, store-scoped service boundary and private service bindings. Derive actor/client from verified identity; enforce the full role/approval policy; validate published object IDs and consent/join proof server-side. Require current expected state for ordinary mutations, idempotent retry/reconciliation, durable audit and monotonic first terminal status/time. Emergency off may tolerate stale/unreadable business state, never unverified/revoked authority. | Concrete implementation and fault-injection tests for each write. Service evidence cannot be replaced by an owner decision. |
| O8 and navigation | Adopt IA candidate A (store home) with B's derived attention reasons and C's per-change prerequisites. Keep the recorded rejected alternatives. Compare three divergent whole-screen concepts; this is an information-architecture baseline, not a selected visual concept. Schedule actual operator/merchant observation against the prototype; synthetic walkthroughs stay unvalidated. | Real participant availability and observations remain pending. No outreach is authorized by this record. |

**Execution boundary.** Use this definition as the comparison baseline after these decisions and the reviewed corrections are reconciled across artifacts. A shared interaction roster must identify verified isolated success, demonstrated read/navigation, and explicitly blocked writes before concepts run. All concepts use that same roster and scenarios. The present dispatch may implement bounded service prerequisites in isolated code worktrees and prepare the next concept/build work; the initial delegation did not include deployment, live-store writes, external outreach, commits or pushes. The subsequent publication instruction authorizes push/merge and implementation dispatch. Human research and actual concept evaluation cannot be recorded as done in advance. The post-selection requirements freeze still follows a real comparison and retained-ideas review.

## Application direction accepted — 2026-10-06

*Decided by owner delegation.* The owner authorized using the remaining recommendations. This accepts the application direction and sequence, with [ADR-0022](0022-operator-store-home-selection.md) selecting the rendered Store home concept and recording its retained B/C ideas. The [definition index](../docs/design/operator-application-definition.md#selected-definition--2026-10-06) reconciles and freezes the target requirements. Historical drafting and partial-acceptance paragraphs above describe their original dates; they no longer imply a pending concept choice. Implementation and release acceptance remain incomplete. This planning decision does not restart the exhausted implementation allowance or authorize deployment.
