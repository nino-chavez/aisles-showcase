# Experience brief — Aisles operator application

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

**Design intent:** `rethink` for the application; `refit` for its existing evidence pages. This brief uses aisles-kit's ADR-plus-brief mechanism. It does not add Blueprint setup or claim its observed-user gate has been met.

**Recommendation:** Give each store a working home that says what is live, what needs a decision, and what the operator can do. Keep the store name and program switch available while the operator examines the evidence. Make the result of a change visible after the action.

## Outcome, audience and evidence limits

*Accepted target*, ADR-0018.

The intended outcome is an operator who can act on the correct store, understand the consequence, and check what happened without opening a terminal. Whether this improves a real operator's work is **not yet measured**.

The primary reader of the application is the proposed agency operator: a strategist or merchandiser running several client stores. A merchant lead needs the controls and evidence for their own store. A principal launches or ends a measured run. These roles and jobs come from the personas and JTBD; **no operator has been observed, and no merchant has been interviewed**. Frequency, workload, terminology and device preferences remain hypotheses.

The reader of this brief is the owner deciding scope, followed by a designer and implementer. The recommendation uses ordinary store language; the matrix keeps exact contract fields and action names so it can be implemented without changing their meaning. It is a design proposal and reference, not a requirements freeze.

Evidence: the owner's direction, the cold review and frames, and the source inventory below. The author opened all nine frames. The frames establish appearance; they do not prove interaction. The synthetic fixture establishes neither user need nor live capability.

## What is already decided

*Decided*, ADR-0001–0004, ADR-0006, ADR-0010, ADR-0012, ADR-0014, ADR-0015 and ADR-0017, through the [decision index](../../decisions/README.md) and the individual records.

- Preserve [draft review's change list and page-type by shopper-state grid](../../decisions/0014-console-draft-review-direction.md).
- Preserve [Preview & explain](../../decisions/0015-console-preview-explain-direction.md), its stored rendered pages and **Show in page**.
- Preserve [Reports' selected direction](../../decisions/0017-console-reports-direction.md), uncertainty labels and honest empty states. A date-ready read is not proof of a measurable result.
- Preserve the session trace's landing signals, state probabilities, then page decisions. ADR-0018 retains this page; it has no separate selection ADR in the cited set.
- A switch removes permission or resumes existing permission. New copy, signal meanings, freedoms and test definitions travel through a checked, reviewed version. The application cannot make them live with a toggle.
- Program off pauses the program run; explicit stop aborts it. Program off aborts running **zone tests**, whose comparison it breaks. These are different objects ([04 §5](../04-contracts.md#5-layout-table-and-pointer), owner amendment of 2026-09-30 under ADR-0004).

## The job, in five questions

*Accepted target*, ADR-0018. Job sources remain unobserved hypotheses.

1. **What is happening now?** Which store is selected; is its program on, off or unreadable; which version is live; which run and zone tests are active; which decision needs attention?
2. **What is next?** Review a draft, inspect a suspect section, change a meaning, ask for merchant approval, or read a run. Emergency off is available without following that order.
3. **Who is involved?** The operator proposes and operates. The merchant approves copy and expanded freedom and can switch off. The principal launches or ends the program run. A developer adds capabilities configuration cannot express.
4. **When and where?** Proposed: desk work for review and tuning; a phone must support checking store identity, switching off and checking the response. No observed frequency or device preference is claimed.
5. **What can they do here?** Follow a question from evidence to an authorized action and its recorded outcome, then return to the same store and working context.

| Job | Application responsibility | Evidence or boundary |
|---|---|---|
| `operator/JOB-1` — explain a wrong decision | Find a session; read its signals, state and chosen options; open the exact historical version | Trace remains read-only; editing today's meaning cannot rewrite a past session |
| `operator/JOB-2` — change a signal's meaning | Edit plain-language configuration; inspect affected sessions; compile and review a new version | ADR-0012; new state sets require replay. Configuration editing and activation are gaps in today's entrypoint |
| `operator/JOB-3` — respond to a suspect zone | Inspect diagnostic evidence; switch off/current; define and run a test; propose greater freedom | Diagnostic numbers are labeled **not causal**. Widening requires merchant approval and a new version |
| `merchant-lead/JOB-1` — trust the switch | See the freedom map; turn the program off; distinguish the accepted command from observed storefront behavior | Default equivalence and the propagation bound are contract obligations; an acknowledgment alone is not confirmation everywhere |
| Implied — review, publish or roll back | Compare live with draft; see review/validation blockers; publish deliberately; select a previous published version to restore | No permanent unexplained disabled Publish button |
| Implied — define and stop a zone test | Separate a reviewed test definition from one running experiment and its terminal status | Start is not exposed on `OperatorEntrypoint`; stop is exposed but has no CLI verb |
| Implied — move between stores | Choose among memberships and carry store identity through actions, links, return paths and confirmation | No cross-store bulk mutations in this proposal |
| Supporting `merchant-lead/JOB-3` and JOB-2 | Review copy approval and measured results | Approval, report availability and causal confidence are separate states |

## Surfaces

*Accepted target*, ADR-0018. This is a coverage roster, not a final navigation menu. The [IA comparison](operator-application-ia.md) groups these surfaces differently.

- **Stores.** The stores this person may access, with readable status and attention reasons; choose one.
- **Store home.** Program state, live version, current run, important changes, and the next useful action.
- **Program control.** Off/on consequence, action response, and subsequent observation; reachable from every store surface.
- **Changes and draft review.** Draft inventory, comparison, validation, review, publish and version history with rollback.
- **Preview and explain.** The preserved rendered-page view, opened with exact store, table, page and shopper state.
- **Sections and freedom.** Zone inventory, current switch, permitted freedom, diagnostics and a proposed change.
- **Zone test.** Definition, prerequisites, two reviewed arms, run state and stop consequence.
- **Shopper meanings.** Signal meanings, state test sentences, replay requirements and a proposed configuration version.
- **Copy approvals.** The exact text, slot, policy dependencies, approver and review-by date, plus affected versions.
- **Runs and reports.** Run lifecycle and read readiness, separate from immutable report results and their evidence.
- **Sessions and trace.** A bounded session list and the preserved trace; operator/principal access only.
- **Activity.** Applied and refused operator actions with actor, store, time and version/snapshot. This is not an invented task-completion log.
- **Access and recovery.** Sign-in/return, no membership, revoked access, missing object, stale state and failed action.

## Object / action / state matrix

*Accepted target*, ADR-0018, for the experience and confirmations. Contract authority is stated in each group. **Who may act describes the intended authorization, not a claim that console writes are implemented.**

`O` = this store's operator; `M` = this store's merchant; `P` = this store's principal. Memberships contain one role per person per store. `P` includes `O` powers for that store, as decided in [O1.1 in ADR-0018](../../decisions/0018-operator-console-rethink.md#o11-principal-includes-operator-powers); it does not include `M` approval powers. Each inherited action keeps its existing limits and any unresolved conditions. All navigation is limited to authorized objects. Non-members have no read or write action.

The record owner and the person who may act are separate. A table belongs to its store even when the compiler produced it. A report belongs to the reporting system even when a person opens it.

### Store and program

*Accepted target*, ADR-0018. Tenancy follows ADR-0010 and 04 §10; run/switch semantics follow 04 §5's accepted program-run amendment.

| Object and owner | Action; who may act | States / preconditions | Can it be undone? | Confirmation and feedback |
|---|---|---|---|---|
| Store — merchant; membership record administered by principal | Select or switch; O/M/P for own memberships | Available, no membership, revoked, loading, unavailable | Switch back | No confirmation for reading. Cancel any pending mutation before switching. Show selected name, role and destination; clear stale data from prior store |
| Store membership — controlled provisioning | Read own; membership-management UI deferred | One role per person/store; no self-role change/removal, last-principal removal or agency self-grant of merchant authority; merchant grants require recorded merchant authorization | Controlled correction with history, not an agency self-approval path | Access-support route names store and requested change. P22/I32 remains inventoried but is not a first-version concept task |
| Program — merchant-held permission; pointer service records it | Read; O/M/P | `on`, `off`; absent pointer; read unavailable/stale | No mutation | Show “state unavailable” when unreadable, never imply off. Freshness is distinct from switch value |
| Program | `setProgram(off)`; O/M/P (02, 04 §5 and O1.1) | Readable or unknown state; known membership/store scope is required, not a successful pointer read | `setProgram(on)` only while a program run exists and any required merchant approval is current (O1.2); aborted zone tests do not resume | One concise confirmation naming the store and known zone-test loss; if state is unavailable, say running tests may end. Keep focus on **Turn off**; no typed phrase. Show pending, accepted at server time, then observation or “not yet observed” |
| Program | `setProgram(on)`; O/M/P; merchant approval required after merchant off (O1.2) | Running program-run pointer required; otherwise `program_run_not_running`. Merchant approval for the outstanding off action must be known and current; M supplies it | Off | Name store, live version and preserved run. Show “Merchant approval required” until supplied; approval alone does not imply on. Warn that stopped zone tests stay stopped. Refusal shows why and points to principal launch where needed |

### Table, draft and configuration

*Accepted target*, ADR-0018. Review/publish/rollback follow ADR-0002 and 04 §5/§10. Version-based tuning follows ADR-0012.

| Object and owner | Action; who may act | States / preconditions | Can it be undone? | Confirmation and feedback |
|---|---|---|---|---|
| Table/draft — store; compiler creates versions | Open, compare, preview; O/M/P | No draft; compile failed; structural pass; rendered validation absent/present; review null/present; published copy; currently live | Return to prior view | None. Show exact live/draft versions, cause and missing artifacts. Published is not synonymous with live |
| Draft | Record review; O/P | Exact version and reviewed evidence; cannot edit compiled rows by hand | Re-review a new version; no silent erasure of approval | Name version and remaining checks. Persist reviewer/time; source service for this console action is Open O3 |
| Table | `publish`; O/P | Draft exists, correct identity, review and rendered validation present; active test compatibility checked | Rollback to a version this store published before | Confirm store, live → target, run/test implications. Show new pointer/version only on success. `table_not_publishable`, `running_test_changed`, identity failure or conflict keeps the previous state visible |
| Previously published table | `rollback`; O/P | Target belongs to same client and was previously published | Restore another previously published version; this does not revive aborted zone tests | Name versions and test termination. Show pointer result and aborted tests; old previews remain historical evidence, not current approval proof |
| Configuration / freedom map — operator proposes, merchant approves bounds | Edit signal meaning or test sentence; pin allowed choices; O/P | Inside accepted limits; state-set change/new first-view signal needs replay | Discard local proposal or propose a later version | Save is not publish. Show changed meaning and affected sessions when available; unavailable impact is explicit. Activation workflow and durable drafts remain Open O3 |
| Zone freedom — merchant owns approved ceiling | Propose next level; O/P. Approve expanded map; M | One level at a time, inside agency/client ceilings; new checked/reviewed table | Discard proposal; later narrow via a new version | Show exactly what may newly change. No “next freedom” pointer switch. Approval and publication get separate receipts |

### Zone and zone test

*Accepted target*, ADR-0018. Domain authority: ADR-0004, ADR-0006, ADR-0012 and 04 §5. Zone controls use `zoneId`; show its page context, and do not imply a narrower scope than that key controls.

| Object and owner | Action; who may act | States / preconditions | Can it be undone? | Confirmation and feedback |
|---|---|---|---|---|
| Zone — developer's manifest within merchant-approved map | Read options, freedom and diagnostics; O/M/P | Fixed/changing; current/off; omitted/default; insufficient/unavailable evidence | Return | No confirmation. Exposure/render facts have dates and coverage; engagement is unavailable unless its owning source exists. All zone diagnostics say **not causal** |
| Zone | `setZone(off)` / `setZone(current)`; O/M/P; merchant approval after M off under the adopted O1 decision | Published zone identity must be checked; current entrypoint does not perform that check (Open O7); program-off overrides current | Opposite switch only after any required merchant approval; aborted test stays ended | Name store, zone/page scope and test consequence. Show accepted setting; actual storefront confirmation remains separate |
| Zone-test definition — operator | Define treatment per state, compare arms; O/P | Draft; rendered and reviewed with table; published definition | Edit a new draft, never a running definition | Saving does not start. Show both arms, offered-option limits and sample-size requirement. No definition-editor endpoint exists yet |
| Zone-test run — operator | Start; O/P under ADR-0012 and O1.1 | Published definition, matching rendered hashes, own sample-size check, unique run ID, no other test on page type | Stop; cannot undo elapsed assignment | Confirm store, page/zone, arms, horizon and loss of causal read if ended early. **Open O4:** library supports start; entrypoint does not |
| Zone-test run | `stopZoneTest`; O/P | Running; current implementation ends `aborted` before horizon and `read` at/after horizon | New run only | Before horizon, confirm “End without a causal read.” After horizon, distinguish terminal run status from an actually computed result. Show new status and removal from active pointer |
| Zone-test run | Inspect terminal record/result; O/P; M aggregate evidence | Running/read/aborted; result absent or present independently | None | No “winner” from diagnostic numbers or from a status transition alone. Result-storage/read contract remains Open O4 |

### Run, session, report and copy approval

*Accepted target*, ADR-0018. Source authority: 04 §5/§10, ADR-0003/0004/0007, the measurement migrations and report schema listed below.

| Object and owner | Action; who may act | States / preconditions | Can it be undone? | Confirmation and feedback |
|---|---|---|---|---|
| Program run — agency principal; fixed measurement settings | Inspect check/settings/readiness; O/M/P | No run; running; read; aborted. Program may be off while run remains running. Due date and data sufficiency are derived separately | Read only | Show run ID, horizon, windows and counted unit (visitor/location); no progress percentage without a valid denominator |
| Program run | Store chosen sample-size check and `launch`; P | Chosen stored check, published table, active configuration, order join, consent settings, no running run | Explicit stop, which aborts; never delete | Confirm frozen settings and that launch turns program on. Current entrypoint trusts supplied join flags and lacks membership/consent enforcement; O1/O7 delivery proof is required before wiring writes |
| Program run | `stop`; P | Running | Cannot reopen; a new run requires launch | “End this run and turn program off,” naming the store. Show aborted status and pointer separately if they disagree; stop currently writes status before changing pointer |
| Program run | `markRead`; P only under adopted O5 | Target requires eligibility plus review of the saved final report for that run; no-estimate is allowed with its reason. Current code does not enforce the saved-report condition | Cannot reopen | This is a terminal action, **not mark-as-seen**. It records `read`, clears `programRun` and turns program off. Proposed confirmation names those effects; implementing and verifying O5 is required before showing success |
| Session — measurement system | List/filter/open trace; O/P | Classified; exposure-only; defaulted; shopper/simulated; visitor/location; expired/missing | Back to list with filters | No mutation or acknowledgment. Show missing evidence explicitly. Merchant trace access is denied by the current RPCs |
| Report — constrained reporter | Open stored report and its evidence; O/M/P | No stored report; kind `running`/`read`; status `not_yet_decided`/`blocked_srm`/`blocked_unjoined`/`read`; estimate absent/present independently | Read another; immutable records are not edited | No confirmation to read. Show dates, cutoff, traffic, run, denominators and evidence limits. Even `status: read` can have no estimable effect |
| Report | Compute/store a planned report; constrained service, requested by O/P under adopted O1/O5 | Reporter credentials and run settings; planned report allowance; no console endpoint today | Stored report is immutable; no retry to shop for a result | Separate “calculate preview” from “save planned report.” Saving is not `markRead`. Duplicate/refused/storage failures must not appear as saved success |
| Copy approval — merchant approver | Read exact variant/dependencies; O/M/P. Propose text; O/P. Approve/reject/reapprove; M | `draft`, `approved`, `rejected`, `expired`, `retired`; effective approval also depends on review-by and policy revisions | New approval/version; no backdating | Confirm exact text, slot, policy revisions and review-by date. Keep approval distinct from publishing a table. Approval workflow/service delivery is Open O3 |
| Copy approval | Retire proposed for M; expiry from date/policy evaluation | Expired approval cannot be treated as current merely because an old snapshot says `approved` | Reapprove through a new record/version | Show cause and affected live/draft choices; runtime defaulting and recompute are contract requirements, not proven by this fixture |

## Entry, return and failure paths

*Accepted target*, ADR-0018.

- Root opens the member's stores, or the sole accessible store. A valid deep link goes through sign-in and returns to that exact store/object. A remembered store never silently replaces a deep link's store.
- A store's home leads to the specific pending draft, section, test or run. A report opens its saved run/version context; it does not switch the whole application to the newest version.
- From draft review, Preview carries table, page, shopper and test arm. Back restores the selected cell and scroll position. From a trace, Preview carries the historical table and returns to the same session.
- Store switching returns to the new store's home by default. Do not reuse a zone, session or version ID from the previous store. Warn only for a real unsaved proposal; a queued confirmation is invalidated.
- Sign-out, revoked membership or an unauthorized deep link shows no cached client content. Unavailable bindings and expired sessions have recoverable states distinct from “no records.”
- After an action times out, read the authoritative state/history before enabling a retry. Show “outcome unknown” until reconciled. The current API has no expected-generation argument or request idempotency key; stale-decision and retry behavior is Open O7.
- Recovery always offers the relevant reading path or emergency off when authorized. No dead-end failure card and no form submission that claims success from an optimistic toggle.

## Character and anti-goals

*Accepted target*, ADR-0018; carries the existing briefs' calm character.

Five attributes: **situated** (the store is unmistakable), **actionable** (the next permitted action is clear), **accountable** (who changed what and when), **candid** (unknown is not off or zero), **calm** (steady reading and feedback).

Five anti-goals: a metrics dashboard; a deck of disconnected evidence pages; a command-line wrapper exposing implementation terms; an alert inbox that mistakes activity for value; a control panel that lets approvals, publication and measured results blur together.

## Density, hierarchy and language

*Accepted target*, ADR-0018. Numeric targets here are design assumptions to test, not measured usability findings.

At 1440 × 900, store identity, program state/switch, live version, run state and the first unresolved decision must fit in the first frame. At 390 × 844, identity, program state, off action and current feedback must fit without sideways scrolling. On Stores, all three synthetic stores and their status fit in one desktop frame. Long lists use explicit bounds and filters; the existing 200-row session page is not the target.

The eye finds **store and safety state**, then **what needs a decision**, then **evidence**. Reports retain their result-first hierarchy within this shell. Preserve the draft diff above its grid; do not duplicate the whole grid on Home.

Use “section” in operator-facing labels; retain `zoneId` in supporting detail. Define a “version” as the reviewed choices for each page and kind of shopper. Define a “run” as a measured period with settings fixed at launch. Say “Turn program off” and “End run” separately. Never label `markRead` “Mark read.”

Every unavailable action has a specific reason and an owner/next step. “Saved,” “approved,” “published,” “command accepted” and “observed on a storefront request” name different events. No count of decisions or sessions substitutes for lift. Synthetic screens must say **Mock — synthetic data** and nearby prose must say **Every number is invented; do not quote it.**

## Motion, feedback, platform and theme

*Accepted target*, ADR-0018; SvelteKit/Workers platform is *Decided*, ADR-0010.

Keep context still while evidence changes. Use visible pending, applied, refused and unknown states with keyboard focus and accessible announcements. Reduced motion removes optional transitions. A confirmation must state the store and consequence, not ask a generic “Are you sure?”

Desktop supports full tuning/review. Phone supports store selection, emergency controls and their feedback, plus readable evidence. Keyboard, 200% text, focus restoration and increased contrast are required concept states. Do not prune phone controls because the original draft brief assumed desk work.

Use the existing light console system as the provisional baseline: Barlow/Barlow Condensed and its current neutral/pine palette, sourced from the existing page briefs. Client branding stays inside page previews. No new visual system or `DESIGN.md` is selected here. Concepts may propose a coherent evolution; the owner selects later.

Length budget: Home's main decision fits one desktop frame; details open dedicated evidence surfaces. Lists and long traces may continue, with navigation and position retained. Added scope displaces another Home item or becomes a detail route; do not silently increase the Home budget.

## Representative states

*Accepted target*, ADR-0018. The [fixture and scenarios](operator-application-scenarios.md) apply to every IA and, later, every concept. All ten canonical states are kept; none is silently pruned.

| State | Required case |
|---|---|
| Active object | Kettlewick program on, known live version, active run and synthetic zone-test run |
| Upcoming | Kibble draft awaits review; run horizon has not arrived |
| Actionable | Expired copy affects a new draft; program off; zone test stop |
| Dense | Three stores; explicit bounded session list, overflow/large text check; dense draft from existing brief can be reused later |
| Empty | No drafts or reports; no pointer distinct from unavailable pointer; Openhour due read with no counted units |
| Failure | Missing validation/preview; denied membership; binding failure; outcome-unknown mutation |
| Changed by source | Copy expiry; another operator changes the live pointer during review; membership revoked |
| Largest text | Same emergency and review paths at 200% text |
| Increased contrast | Same identity, diff, pending and refusal states without color-only meaning |
| Completed, with undo | Program off confirmed at the pointer; sample storefront observation separate; rollback or resume is explicit and does not resurrect a test |

## Open decisions and owners

*Decided*, the owner by delegation, 2026-10-03, [adopted O1–O8 recommendations](../../decisions/0018-operator-console-rethink.md#remaining-definition-decisions-accepted-by-delegation). The product choices are settled; the work and proof below remain open. These IDs now track delivery, not a repeated request for owner permission.

| ID | Adopted choice | Remaining work and owner |
|---|---|---|
| O1 | P includes O; M has program and zone off/current with merchant approval after merchant off; program/zone holds stay independent. O/P prepare checks/reports; P alone launches/ends/closes. No agency merchant self-grants. P22/I32 deferred. | Developer: authenticated grants, controlled provisioning, independent durable approval records and negative tests. |
| O2 | Fresh pointer plus timestamped storefront observation with named coverage earns observed-effect language. Otherwise “Not yet observed.” | Developer: observation source and measured propagation; keep the existing 60-second target a target. |
| O3 | Expired-copy review → safe draft → review → publish first. `reviewBy` is inclusive through its UTC date. | Developer: align eligibility boundaries; durable copy/config/review services and activation. |
| O4 | Stop and close abort still-running zone tests and clear active references without rewriting terminal tests. No lost-test read is invented. | Developer: joined start/hashes/sample-check/results, cleanup and end→launch/retry tests. Core repairs are dispatched; no proof claimed yet. |
| O5 | P explicitly closes only after eligibility and review of a saved immutable final report for that run. Honest no-estimate results may close. | Reporting/service developer: validate saved report/run/cutoff and limits; enforce monotonic terminal state. |
| O6 | Available delivery diagnostics only; engagement unavailable until sourced; diagnostics are not causal. | Measurement owner: real source evidence for any future engagement metric. |
| O7 | Authenticated store/actor, valid published IDs, current proof, ordinary-write freshness, idempotency/reconciliation, audit and first-terminal-state preservation. Emergency off tolerates stale business state, never missing authority. | Developer: concrete service boundary and negative/fault-injection tests per write. |
| O8 | ADR-0022 selects rendered Store home A with the recorded B/C ideas. The comparison is complete; integrated-app review and user observation remain. | Research/design: actual operator/merchant sessions and comparison evidence; no observations or measured preference are claimed. |

The delivery plan owns remaining work order and the acceptance gates. It keeps research, isolated proof and production delivery distinct.

## O1 first decision: may a principal also operate a store?

*Decided*, the owner, 2026-10-03, candidate B. [O1.1 in ADR-0018](../../decisions/0018-operator-console-rethink.md#o11-principal-includes-operator-powers) owns the permission decision. The comparison below records the alternatives; application implementation remains open. The later delegated decision below settles the remaining O1 policy choices.

The owner accepted the recommendation that a principal can do the operator's work in each store where they have principal membership. The merchant still owns copy approval and approval of greater freedom. This suits the accepted small-agency planning assumption without requiring an owner who also operates a store to use a second identity. It explicitly broadens the intended principal permissions; no current user's service permissions changed.

**Sources checked before the choice.** [04 §10](../04-contracts.md#10-console-tenancy) proposed three roles and gave the principal reading and membership administration. The owner's later program-run decision in [04 §5](../04-contracts.md#5-layout-table-and-pointer) adds principal-only launch and stop. Neither assigned publication or configuration tuning to the principal before O1.1. The contract now points to that decision. Current console source stores exactly one role per person/store (`src/lib/server/auth.ts:1–6` and `supabase/migrations/20260928120000_console_tenancy.sql:13–18`, both in aisles-console at `f2a6215`). Candidates A and B can retain the one-role membership shape. Candidate C requires changing it to represent multiple simultaneous role assignments. No production permission enforcement is established by this document.

| Candidate | One agency owner also needs to publish | Principal who should only oversee work | Merchant approval and other stores | Trade-off |
|---|---|---|---|---|
| A — separate, exclusive roles | An operator must perform the action; the principal's identity lacks the grant | Naturally restricted from operator writes | No automatic approval or access outside memberships | Least change, but one identity cannot hold both responsibilities in a store |
| B — principal includes operator duties (selected) | Can review, publish, roll back, tune configuration and run zone tests within the operator's approved bounds | Also receives those operational powers; this choice does not provide an oversight-only principal | No merchant-approval power and no access outside memberships | Simple for a small agency, with deliberately broader principal powers |
| C — assign each responsibility separately | The same person can operate only after an explicit operator grant as well as principal | Can retain principal alone | Merchant authority remains separately controlled; grants remain per store | Finer control, but changes the one-role membership contract and adds grant/revocation cases |

**Shared constraints.** The selected choice retains these constraints: ordinary operators do not gain principal-only launch/stop authority; no role receives access to another store by job title; neither agency role gains the merchant's copy or freedom approval; allowed writes still need their own validation, confirmation, audit and server enforcement. Membership administration must not become an indirect self-approval path. Choosing B alone did not settle delegation. The later O1 decision requires controlled merchant provisioning and defers membership-management UI.

**What would justify revisiting the choice.** Reconsider A if principal and operator duties must belong to different people. Reconsider C if principals need different operational powers from one another, or oversight-only principals are required in the first release. No observed agency workflow establishes those needs yet.

**Decision recorded.** The owner answered “yes” to B. Role/action rows and acceptance criteria now include principals wherever operators may act, under the same conditions. Retain A's separation of merchant approval and C's explicit per-store memberships; leave C's multiple-role storage model out. O1.2 below now settles merchant approval for program resume. The later delegated O1–O8 decisions settle zone controls, delegation and report computation/close; their implementation remains separate.

## O1 second decision: merchant approval before program resume

*Decided*, the owner, 2026-10-03. [ADR-0018 O1.2](../../decisions/0018-operator-console-rethink.md#o12-merchant-approval-before-program-resume) owns the rule: after merchant off, a merchant must approve turning that store's program back on. P inherits O powers, not this approval authority. Another agency write or a new launch cannot bypass the requirement.

P03/I23 show whether approval is required, approved for the current off action, or unavailable. Approval is distinct from activation. Missing or unreadable approval blocks on, while emergency off keeps its existing rules. J05 and AC-05.9–05.13 cover the handoff, invalid approval, repeat off and launch bypass. Storage, authenticated enforcement and concurrency remain Open O7; current pointer operations do not enforce this rule.

## Sources checked and what comes next

*Accepted target*, ADR-0018, as the evidence record and next-step boundary.

Read locally on 2026-10-02: aisles-kit `37ff21a`, aisles-core `73d6f22`, aisles-console `f2a6215`. These are source snapshots, not deployment receipts. Console `431fbc3` already contains the empty-period wording fix; no report source was edited here.

| Claim | Primary source inspected |
|---|---|
| Jobs and their evidence gaps | the research initiative (not included), Operator, Merchant lead and Gaps |
| Table/run/switch and role contract | `aisles-kit/docs/04-contracts.md:436-658,1205-1234@37ff21a`; `docs/02-functional-architecture.md:151-169` |
| Available operator methods and caller trust | `aisles-core/src/edge/operator.ts:1-255@73d6f22`; `src/edge/worker.ts:93-148` |
| Refusals, reversibility and test termination | `aisles-core/src/pointer/operations.ts:115-255@73d6f22`; `src/edge/workers/pointer-object.ts:109-149` |
| Run/read and copy shapes | `aisles-core/src/contracts/program-run.ts`; `layout-table-and-pointer.ts`; `copy-variant-and-approved-asset.ts` at `73d6f22` |
| Actual measurement objects and role-limited traces | `aisles-console/supabase/migrations/20260929155220_measurement.sql`; `20260929230000_session_trace.sql` at `f2a6215` |
| Report ownership, dimensions and counting unit | migrations `20260929220000_read_reports.sql`, `20260930020000_read_reports_run.sql`, `20261001090000_assignment_units.sql`, `20261002100000_cart_link_units.sql`; `aisles-core/src/analysis/read.ts:190-202,283-439@73d6f22` |
| Current missing shell/actions | `aisles-console/src/routes/+layout.svelte`, `+page.ts`, `drafts/review/+page.svelte:103`, `src/lib/server/previews.ts:222@f2a6215` |

The earlier-project reference supplies a method, not evidence for Aisles' personas; the [IA record](operator-application-ia.md) names the specific material used. This brief, the synthetic fixture, scenarios and IA comparison receive a non-Claude review, then the owner's review. The owner adopted the current recommendations by delegation; evidence and implementation remain separately tracked.

**Definition selected; implementation evidence remains separate.** The October 2–3 sequence above records the definition and comparison work. The October 6 delegation accepts the remaining recommendations; ADR-0022 selects rendered Store home and the definition index records its freeze. Continue with the current delivery plan. Do not repeat the concept-choice gate or treat a synthetic control as a verified service write.
