# Aisles

Aisles was an experiment in a storefront that arranges itself around why a shopper came. It reads
the signals behind a visit, decides which kind of shopping is happening (deciding, comparing,
hesitating, exploring), and shows a page arranged for that. It ran from July to October 2026 as a
prototype, a set of design documents and a partly built kit.

**Status: stopped.** I have stopped work on Aisles. Nothing here is maintained, and the hosted
demos are offline. This repository keeps the work in one place so it can be read.

An independent project by Nino Chavez. It is not a BigCommerce or Shopify product. Every brand in
it (Haven, Volt, Ember, Kibble & Co., Kettlewick, Openhour) is fictional, and all catalog data is
demo data.

## How it developed

| When | Stage | Folder |
|---|---|---|
| July–August 2026 | **Prototype.** A headless storefront on a BigCommerce sandbox store. 31 weighted rules infer one of four shopper personas; a model then assembles the category page from a fixed set of building blocks, and every layout is checked against a typed schema before it is shown. Three fictional brands share one codebase. | [`prototype/`](prototype/) |
| September 2026 | **Design.** The idea was reshaped into a kit with three parts: an intent audit of a store's past visits, a composition kit that fills named zones inside a store's existing pages, and a reference storefront. Layouts are decided ahead of time and reviewed, nothing is written while a page is served, and a holdout group keeps seeing today's page so the result can be measured. | [`design/`](design/) |
| September–October 2026 | **Kit code.** The shared contracts and compilers, the operator console, and one storefront app serving three fictional reference stores on Shopify development stores. Partly built; never released. | [`kit/`](kit/) |

The most useful finding came from reviewing the earlier prototypes before the kit was designed:
control moved steadily away from the model, and **nothing was ever measured**. None of them
compared shoppers who saw Aisles with shoppers who did not, against real orders. The kit's
design puts that measurement first.

## Repository map

```text
.
├── prototype/        the July–August 2026 storefront (SvelteKit, BigCommerce Storefront API)
├── design/           the September 2026 architecture: solution overview, contracts, build plan, ADRs, diagrams
│   ├── docs/         read 01 to 06 in order
│   └── decisions/    ADR-0005 to ADR-0025
└── kit/
    ├── core/         contracts, compilers, validation, the layout table, the edge worker
    ├── console/      the operator console (SvelteKit on Cloudflare Workers, Supabase sign-in)
    └── storefront/   one storefront app, three fictional reference stores
```

## Running it

Each folder is its own Node project. None needs a secret to build. Checked on 2026-12-08:

| Folder | What passed | What did not, and why |
|---|---|---|
| `prototype/` | `npm run check`, `npm run build` | It needs a BigCommerce store and a model key to serve real pages |
| `kit/core/` | `npm run typecheck`; 1,395 of 1,396 tests | 3 integration suites need a local Postgres; 1 test reads the prototype from its old location |
| `kit/console/` | `npm run check`, `npm run build`; 569 tests | Browser tests need Playwright's browser installed |
| `kit/storefront/` | `npm run check`, `npm run build`; 419 tests | |

`kit/console` and `kit/storefront` depend on `kit/core`. Their `package.json` files point at
`file:../core`; run `npm install` in `kit/core` first.

## What is not here

Twelve repositories went into this one. Left out on purpose:

- A retailer-branded fork of the prototype, which used a real retailer's name.
- Material tied to my employment at the time: strategy notes addressed to the platform company,
  research that read an employer-side repository, and the intent-audit tool, which reused code
  from one.
- The research notes behind the design (prior-art and platform reviews), which read other
  repositories in detail.
- Working records: agent review logs, dispatch receipts, screenshots and captures, and demo-reel
  media.
- Everything after October 2026.
- Every repository's git history. This is a fresh repository built from cleaned copies of the
  files.

Some documents still mention material that is not included. Those mentions are left as plain
text, without links.

## License

MIT. See [LICENSE](LICENSE).
