---
adr: 0022
status: Accepted
date: 2026-10-06
serves: [operator/JOB-1, operator/JOB-2, operator/JOB-3, merchant-lead/JOB-1]
---

# ADR-0022 — Use Store home as the operator application's structure

## Decision — accepted by delegation

Select rendered concept A, Store home. Keep a stable selected store, its current role and emergency program control visible. Open work through permanent store-scoped destinations; do not require a queue item or a wizard stage to reach an object.

The owner delegated the remaining recommendations on 2026-10-06 in the source record. This selects the recommended rendered structure, not a claim that the owner personally inspected every frame. It closes ADR-0018's concept-choice gate. Required definition reconciliation and implementation acceptance remain explicit below.

## Compare the same jobs

The concept brief owns the runnable comparison and captures. All concepts use Mock — synthetic data; every fixture figure is invented and must not be quoted as an outcome. Their controls do not save to services.

| Job | A: Store home | B: Work queue | C: Guided work |
|---|---|---|---|
| Review replacement copy and a draft | Stable Changes destination, with store state alongside the next action. | Strong explanation of why an item needs attention, but quiet objects need a separate entry. | Clear prerequisites, but the whole store cannot share one stage. |
| Investigate a section while a program runs | Sections and runs have independent destinations. | Depends on a derived item to make work obvious. | Splits one investigation across preparation and operation. |
| Turn off from a trace | Persistent control survives the deep evidence route. | Control can survive too; changing queue items adds store-context risk. | Control must escape the stage sequence. |
| Read a report with no estimate | Run state, report evidence and explicit Close remain distinct. | The item needs a correct resolution rule. | A completed step can misleadingly imply a completed run. |

The parent reopened A/B/C desktop draft frames and phone trace frames, plus A's no-estimate report frame, during selection. Earlier captures cover the shared scenarios. This supports a structure choice; it is not cold review of the selected integrated app, a usability result or a complete phone acceptance check.

## Retain useful parts of the rejected concepts

*Decided.* Fold these into A during implementation, by hand, while retaining one coherent structure:

- From B, keep short attention reasons on Stores and Store home. Every reason comes from a current stored fact and links to that exact object. Leave out assignment, snooze, Done buttons and a new task database: those would add a second workflow system.
- From C, keep prerequisites beside consequential actions such as review, publish, launch and Close. Each item links to its actual evidence or required action. Leave out a global numbered wizard: several independent changes and runs can coexist.
- Preserve the accepted draft comparison, Preview & explain views, trace reading order and report uncertainty treatment. Group Meanings & copy in the main navigation while keeping their distinct logical surfaces and permissions.
- Keep navigation reachable on phone through a labeled expandable menu. The comparison's clipped horizontal menu is not the final mobile requirement. Store identity and emergency off remain outside the collapsed menu.

## Definition and implementation boundary

The BRD, PRD, stories, page inventory, interaction inventory and journeys keep their stable IDs and full scope. The [definition index](../docs/design/operator-application-definition.md) records the reconciled baseline and hashes. Copy expiry remains UTC. A local reporting calendar does not alter approval expiry, conversion windows or the fixed final horizon.

The delivery plan owns implementation order. No remaining mandatory service may be represented as complete by a disabled control. A must pass real role journeys, phone/desktop and keyboard tests, and a cold whole-screen review before the application is release-ready.

## What would change this

Observed operators repeatedly losing cross-store work could justify promoting the attention list. Observed inability to complete a specific consequential action could justify stronger guidance within that action. Neither would automatically justify replacing the whole store structure.
