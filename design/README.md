# Aisles kit

Architecture and solution documents for building Aisles. Aisles has three parts that share one set of contracts:
- an intent audit;
- a composition kit that works inside a client's existing storefront;
- a reference storefront built on the same contracts.

No product code lives here yet. These documents are where the build starts.

**Start with [docs/01-solution-overview.md](docs/01-solution-overview.md).**

## Reading order

| Step | Document | What it answers |
|---|---|---|
| 1 | [Solution overview](docs/01-solution-overview.md) | What gets built, in what order, and where each decision stands |
| 2 | [Functional architecture](docs/02-functional-architecture.md) | Who uses it, what it does for them, and the rules it keeps |
| 3 | [Technical architecture](docs/03-technical-architecture.md) | How it runs: core and host layers, runtime, compile, measurement, security |
| 4 | [Contracts](docs/04-contracts.md) | The exact shapes every part agrees on |
| 5 | [Intent audit](docs/05-intent-audit.md) | The first build slice |
| 6 | [Build plan](docs/06-build-plan.md) | Slices, gates, acceptance tests per job, risks, the owner's decisions |

## Status

The owner accepted docs 01–06 and ADRs 0005–0012 on 2026-09-26. Each design section carries one of three tags:

- **Decided** — accepted, with the ADR that owns it. ADRs 0001–0004 are accepted and live in the research initiative.
- **Proposed** — new here, with its ADR number (0005–0011), awaiting the owner.
- **Open** — blocked, with the blocker and its owner.

## Layout

```text
docs/                        the architecture and solution documents, in reading order
docs/diagrams/               diagram sources (HTML) and the PNGs the documents embed; run export.sh after editing a source
docs/design/                 the merchant page's experience brief, direction ledger, concepts and their captures; build_merchant_page.py builds the page
docs/evidence/screen-reviews/ cold and direction-conformance reviews of the merchant page, with the captures each one judged
sales/                       the merchant page itself (sales support); built, never edited by hand
decisions/                   ADR index; 0005–0013 accepted here (0013 is the merchant page's direction), 0001–0004 linked from the research initiative
research/prior-art/          what each earlier prototype proved, with code citations, and the reuse map
research/canonical-patterns/ vendor-documented patterns behind the technical choices
```

## Related work

- The research initiative (not included) It holds the accepted decision memo, ADRs 0001–0004, the personas and jobs, and the fact-check.

## Rules

