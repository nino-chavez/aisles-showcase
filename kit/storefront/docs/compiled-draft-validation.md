# Validate a completed draft locally

Use this mode only with the `clientId`, `tableVersion`, and `contentHash` from Core's completed compile receipt. It validates that exact saved draft with this storefront's renderer. It does not change the draft, record a review, approve anything, publish anything, or establish remote trust.

Run this command with paths to a saved immutable draft and a new output directory. The output directory must not already exist. Its parent must already exist and use its real path, with no symbolic links. On macOS, use `/private/var` rather than its `/var` alias for temporary output.

```
VALIDATE_MODE=compiled-draft \
VALIDATE_TABLE=/absolute/path/to/draft.json \
VALIDATE_OUT=/absolute/path/to/new-output-directory \
VALIDATE_CLIENT_ID=client-id \
VALIDATE_TABLE_VERSION=table-version \
VALIDATE_CONTENT_HASH=the-completion-hash \
npm run validate:rendered
```

On success, `rendered.json` records the renderer result. `previews/index.json` and its pages preserve that same hash. Compiled-draft mode renders once, runs fallback and axe checks against that `RenderSet`, then saves pages from those exact render objects. Each page includes its markup, stylesheet, catalog images, and embedded WOFF2 fonts; it makes no load-bearing external stylesheet, font, or image request. `evidence.json` is renamed into place last and is the local completion marker. A partial write leaves no completion marker. It records hashes of the exact source bytes, report, index, and every preview page.

The embedded fonts come from the pinned Fontsource 5.3.0 packages already declared in `package.json`: `@fontsource-variable/dm-sans`, `@fontsource-variable/fraunces`, `@fontsource-variable/newsreader`, and `@fontsource/dm-mono`. Their local `opsz.css`, `400.css`, and `500.css` files supply the existing families, weight ranges, and optical-size faces; each page carries the packages’ license text beside the embedded font CSS. The installed package `LICENSE` files identify the SIL Open Font License 1.1. Compiled mode removes only the known Google font link and Openhour's known Google font `@import` after replacing them. The resource checks also cover rendered `<style>` elements and `style` attributes. An external import or CSS URL prevents completion.

The renderer checks supported layouts, fallback use, and axe findings in jsdom. It does not measure color contrast because jsdom has no layout engine. It is local storefront evidence, not production validation or a human review record. The next missing service is authenticated review ingestion that binds an actual reviewer to the inspected exact evidence set.

The output directory is exclusively created, then opened read-only as a no-follow directory handle. The handle stays open until writing and any failure cleanup finish. Before each artifact write and cleanup, validation compares the pathname's `lstat` identity with the held directory handle's device and inode. If an observed post-claim replacement is found, validation rejects it without writing through that path. This is a bounded accidental/concurrent replacement guard, not a hostile-filesystem sandbox: the local filesystem must be trusted. A process with the same user's filesystem privileges can still race pathname checks, and the handle plus repeated comparisons are not an atomic security guarantee.

## Replay exact saved inputs in the local Linux renderer

Use `scripts/check-local-renderer-process.mjs` to replay a saved table and its saved compile-source snapshot. Supply all three saved-input variables below. Without them, the command runs its existing synthetic fixture smoke check.

Docker must be running, and this checkout needs its installed dependencies. Use an immutable image ID from the matching renderer build. Choose a new output directory whose parent already exists and uses its real path.

Run the command with the saved files and their compile-job ID:

```
AISLES_LOCAL_RENDERER_OUTPUT=/absolute/path/to/new-proof-directory \
AISLES_RENDERER_IMAGE_ID=sha256:the-immutable-renderer-image-id \
AISLES_LOCAL_RENDERER_TABLE_PATH=/absolute/path/to/table.json \
AISLES_LOCAL_RENDERER_SOURCE_PATH=/absolute/path/to/source.json \
AISLES_LOCAL_RENDERER_COMPILE_JOB_ID=the-saved-compile-job-uuid \
node scripts/check-local-renderer-process.mjs
```

The checker reads bounded regular files without following symlinks. Core supplies the table and snapshot limits. It verifies the snapshot against the exact table, runs `DockerRendererProcess`, and verifies the complete returned evidence with Core. A deliberately changed preview page must then fail verification. `receipt.json` records the exact identities, file hashes, checks, image ID, and confirmed container cleanup.

This is a local replay. Its generated request ID and asserted service outcome do not prove database admission, hosted execution, publication, human approval, or release readiness. A passing replay does not explain an earlier intermittent failure. Keep the renderer logs and partial output when a run fails.

## Local verification, 2026-10-05

Focused tests verify the Kibble, Kettlewick, and Openhour outputs; they cover a changing renderer, a real axe `image-alt` violation, a rehashed changed draft with its original external completion hash, initial symlink rejection, exclusive claims, partial evidence-write cleanup, and a deterministic post-claim symlink replacement. The external-hash regression was mutation-checked by temporarily removing that comparison: its test failed, then the comparison was restored.

The broad review found repeated rendering, external fonts, and missing failure checks. Those issues were repaired. The focused review retained those repairs and found one remaining path: CSS inside rendered HTML could request external resources. Three new regressions reproduced that gap before the parent repaired it. They cover an import, a stylesheet URL, and an inline style URL. The final CSS repair passed local tests but was not independently re-reviewed; the two-review allowance is exhausted.

After that repair, `npm run check` passed with zero errors and 16 existing warnings; `npm test`, `npm run build`, and `git diff --check` passed. A new Kibble synthetic-fixture bundle preserved the original source bytes. Its 25 pages matched the report and index, and all 27 recorded artifact hashes matched the saved files. This is local artifact verification, not a full visual or device acceptance review.

This source remains uncommitted on `compiled-draft-validation`; no publication or deployment occurred. Authenticated evidence ingestion and the human-review write path are later work.

## Local Linux packaging proof

The renderer now has a local Linux/AMD64 package at `renderer/Dockerfile`, matching Cloudflare’s documented [container architecture](https://developers.cloudflare.com/containers/concepts/architecture/). It uses the pinned Node 22 Bookworm Slim image, installs the existing lockfile with `npm ci`, and runs the existing compiled-draft command as the unprivileged `node` user. The build context includes only the packaged Core dependency, renderer source, local catalog assets, CSS, and pinned Fontsource packages. It excludes repository history, environment files, cloud configuration, worktrees, host dependencies, unrelated tests, and prior output.

The final local Docker proof passed on 2026-10-05: all three supported fixtures succeeded and all three invalid-input cases failed with their expected diagnostic. The parent independently rehashed every saved artifact. Verification receipt records the exact image, checks and scope. Run it again with a new absolute output path:

```
node scripts/check-renderer-container.mjs /absolute/path/to/new-proof-directory
```

Docker must be running; the host script uses Node’s built-in modules and does not need a host `node_modules` directory.

The script builds for `linux/amd64`, records the immutable image ID and selected source hashes (not a complete build-input manifest), then runs that exact image with UID 1000 for one bounded attempt per case with no network, no inherited credentials, a read-only root filesystem, and disposable tmpfs mounts for Svelte/Vite and process caches. Each render has a 300-second timeout, 2 GiB memory, two CPUs, and 256 processes. A dedicated writable bind mount below the caller’s output directory preserves result files after the process exits; disposable tmpfs mounts cannot do that. The script also preserves stdout, stderr, mutated negative inputs, and `summary.json`. It removes only containers carrying its unique run prefix; it does not prune images, containers, or caches.

The three real synthetic drafts—Kibble, Kettlewick, and Openhour—must succeed without changing their input bytes. The evidence source and preview index carry the full client, table-version and content-hash identity. The rendered report carries table version and content hash. The proof independently recomputes every SHA-256 recorded by `evidence.json` and requires the report, index, and page sets to match. A wrong expected completion hash, a validly rehashed unknown brand, and a validly rehashed unsupported page type must each exit nonzero, retain `rendered.json` with the expected diagnostic, and produce no success evidence.

This proves only that the current local renderer can be packaged and invoked under the stated Linux limits. It does not prove browser appearance, a hosted Cloudflare call, table-preview materialization, rerender selection, merchant acceptance, cost, deployment, cleanup, or publication.

The independent review used one broad pass and one focused verification. The final parent fixes cover uncertain container creation and the deliberately partial source-hash receipt. Their local checks passed; no further independent pass ran. The work remains uncommitted in `renderer-linux-proof`, with the original `compiled-draft-validation` worktree preserved.

## Verify connected Container recovery locally

Use `scripts/check-renderer-connection.mjs` with three arguments: the absolute Console checkout, an explicitly owned disposable loopback PostgreSQL URL, and a new absolute output directory. Docker and installed dependencies are required. The database must already contain the Console migrations; the harness creates synthetic roles and jobs there.

The complete run checks the restricted database connection, saved-attempt recovery, authority refusals, frozen R2 output and completion reconciliation. Add `--stop-recovery-only` to check just the database identity guard and two stop conditions against real local Containers. One changes the registered image binding, renderer version and capability before stopping the saved owner. The other injects an empty image into an actual native inspection and records both observations. Neither starts a new process under the old input.

`receipt.json`, the raw Durable Object SQLite files and the Wrangler log preserve the stop identities and outcomes. Both adverse stop cases must fail against the old adapter before the repaired adapter is accepted. The registered local image alias test does not establish a hosted rollout; the empty-image case is explicitly injected. Production data/schema writes, renderer deployment, paid activation, credential changes and persisted-artifact deletion remain held.
