# Draft fixtures

Copied from aisles-core `docs/design/concepts/data/` at f31db7e, the data the owner compared the draft-review concepts on (ADR-0014).

- `kibble-draft-1.json`: the real Kibble & Co. draft, compiled with live Jev answers on 2026-09-27. Kibble & Co. is a fictional brand.
- `kibble-draft-2.synthetic.json`, `dense-client.synthetic.json`: synthetic.
- `diff-2-vs-1.json`: the output of aisles-core's `diffDrafts`.
- `failure.json`: a real compile failure from `compileDraft`.

The console reads drafts through a source interface; these fixtures back it until the R2 draft store is wired.

Preview fixtures: the real kibble-draft-3 (compiled with live Jev answers on 2026-09-28 from manifest kibble-reference-3 and config kibble-reference-2, then passed through the reference storefront's rendered validation), as stored in R2:
- `preview-kibble-draft-3.table.json`: the stamped table.
- `preview-kibble-draft-3.index.json`: its preview index, re-rendered with zone anchors (storefront bc87dd5).

Preview-test inputs copied from aisles-core `856cda4`, so the console's preview test works with the packed core package:
- `preview-kibble-preview.concept.json`: `docs/design/preview-concepts/data/kibble-preview.json`.
- `preview-kibble-draft-2.index.json`: `test/fixtures/previews/kibble-draft-2/index.json`.

Stored inputs, byte-for-byte what R2 and KV hold for Kibble & Co. (checked 2026-09-28), so the console's labels and tests stay tied to the versions its sample tables were built from while aisles-core's live Kibble fixtures move on (ADR-0016's Routine shop is `kibble-reference-4`):
- `kibble-reference-3.manifest.json`: `clients/kibble-and-co/manifests/kibble-reference-3.json`.
- `kibble-reference-2.config.json`: `clients/kibble-and-co/configs/kibble-reference-2.json` in KV.
- `synthetic-copy-1.copy-set.json`: `clients/kibble-and-co/copy-sets/synthetic-copy-1.json`.
