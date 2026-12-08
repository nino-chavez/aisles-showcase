# Aisles operator application — definition review

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

## Read the application as a whole

*Accepted target*, ADR-0018. The adopted baseline defines what this application must let people do with the selected Store home structure. No improvement in operator outcomes has been measured.

Read the [business requirements](operator-application-brd.md), [journeys](operator-application-journeys.md), [page inventory](operator-application-pages.md), [interaction and state inventory](operator-application-interactions.md), [product requirements](operator-application-prd.md), and [user stories](operator-application-stories.md). The [brief](operator-application-brief.md), [same-data scenarios](operator-application-scenarios.md), [fixture](operator-application-fixture.json) and [navigation comparison](operator-application-ia.md) supply the selected experience baseline and evidence boundary. The [historical visual companion](../diagrams/operator-application.html) shows all twelve journeys and the main object-state relationships. The earlier October 3 corrections passed their scoped final review. That receipt predates the delegated policy changes; the October 3 wave has separate review and integration checks. The owner accepted the [O1–O8 recommendations](../../decisions/0018-operator-console-rethink.md#remaining-definition-decisions-accepted-by-delegation); remaining work is tracked in the delivery plan. The [BRD gate table](operator-application-brd.md#what-must-be-decided-or-built-before-concepts) separates those choices from missing services and later research. The comparison used a shared service roster. The selected integrated application still requires complete browser, keyboard and phone acceptance; historical figures are not that evidence.

On 2026-10-03 the owner accepted [O1.1 in ADR-0018](../../decisions/0018-operator-console-rethink.md#o11-principal-includes-operator-powers): principals include operator powers within their assigned stores; merchant copy and freedom approvals remain separate. The [three-option comparison](operator-application-brief.md#o1-first-decision-may-a-principal-also-operate-a-store) records the choice. The owner also accepted [ADR-0018 O1.2](../../decisions/0018-operator-console-rethink.md#o12-merchant-approval-before-program-resume): after merchant off, a merchant must approve turning the program back on. The later delegated decision settles the remaining current choices. These are product permission decisions, not deployed permission changes.

## Shared identifiers and coverage boundary

*Accepted target*, ADR-0018. IDs identify logical surfaces and behaviors; they do not mandate routes, separate pages, menus or layouts. The first scope is the store-scoped operator application and the merchant/principal actions required to operate it. Shopper storefronts, developer provisioning and general agency administration are outside this page inventory; their handoffs must still be named.

Pages: P01 Stores; P02 Store home; P03 Program control; P04 Changes; P05 Draft review; P06 Version history; P07 Preview and explain; P08 Sections; P09 Section detail and freedom; P10 Zone-test definition; P11 Zone-test run; P12 Shopper meanings; P13 Copy queue; P14 Copy detail; P15 Runs; P16 Run detail; P17 Report; P18 Sessions; P19 Session trace; P20 Activity; P21 Access and recovery; P22 Memberships

Journeys: J01 Enter and switch stores; J02 Review and publish; J03 Roll back; J04 Respond to a suspect section; J05 Turn the program off and resume; J06 Define and run a zone test; J07 Change shopper meanings; J08 Approve copy; J09 Check and launch a program run; J10 Read and close a run; J11 End a run; J12 Manage access

Interactions: I01 Sign in and recover; I02 Switch store; I03 Load or refresh current state; I04 Compare draft; I05 Open exact preview and return; I06 Record review; I07 Publish; I08 Roll back; I09 Zone off; I10 Zone current; I11 Propose freedom; I12 Approve freedom; I13 Define zone test; I14 Start zone test; I15 Stop zone test; I16 Edit meanings; I17 Compile configuration; I18 Submit copy; I19 Approve copy; I20 Reject copy; I21 Expire copy; I22 Program off; I23 Program on; I24 Store sample-size check; I25 Launch run; I26 Compute and read report; I27 Close run (markRead); I28 Stop run; I29 Find sessions; I30 Read trace; I31 Read activity/history; I32 Manage memberships; I33 Sign out

The inventories own the detailed rows. Other documents link to their IDs rather than redefining them. Additional coverage needs an explicit row, source and scope decision. The adopted O1 policy governs grants; no hidden default may expand it. P22/I32 stay inventoried but deferred.

## Selected definition — 2026-10-06

*Decided* under the owner's delegation. The selection is concept A, Store home. The accepted amendments below qualify the existing detailed requirements without changing their identifiers.

| Existing scope | Current rule and owner |
|---|---|
| P01–P03 and every store surface | [ADR-0022](../../decisions/0022-operator-store-home-selection.md): Store home, stable store/role/control context, derived attention reasons from B and local action prerequisites from C. Phone navigation expands into a labeled menu. No global wizard or separate task database. |
| P04–P07, I05–I08, J02/J03 | [ADR-0020](../../decisions/0020-render-preview-selection.md) owns immutable preview selection; [ADR-0021](../../decisions/0021-immutable-review-publication.md) owns exact source/render review, publication receipts, byte-verified reads and rollback. Metadata stamps alone never qualify a publication. An earlier reviewed render remains eligible only for the same unchanged source with valid evidence and current authority. |
| P15–P17, I24–I27, J09/J10 | [ADR-0023](../../decisions/0023-store-local-report-calendar.md): freeze the store's named timezone and monthly cutoff instants at launch; report cumulatively from run start. Preserve final-close authority and already-launched plans. Legacy missing schedules remain explicitly unavailable for monthly reports. |
| P10/P11, I13–I15, J06 | Retain the accepted section-test scope, including zone-specific sample check, exact published arm evidence, start, stop and result. Terminal state alone is not a result. |
| P22/I32, J12 | Keep the existing membership-management deferral and explicit access-support route. No new feature is deferred. |

The freeze manifest records the selected target documents and their exact hashes. It is a pre-build baseline, not an acceptance-test receipt. Later changes name the amended decision or requirement and receive a new version; routine implementation does not reopen settled choices.

The parent inspected the rendered concept frames named in ADR-0022. The concepts include synthetic and unavailable-service states. Selection closes the structure choice; it does not establish successful writes, usability, accessibility or a completed application. The full integrated app still needs observed role journeys and cold review.

The delivery plan is the sole current work sequence. Earlier definition review records and the prior execution handoff keep their original scope and outcomes.
