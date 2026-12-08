# Aisles walkthrough: storyboard

## Local recording plan — October 11, 2026

Build the next videos from the local synthetic operator workflow. The original
deliverables remain a 3–4 minute master and a 60-second cut. Production
activation is a separate held assignment.

The October 11 rehearsal completed exact preview review, publication, a saved
section-test comparison, and restoration of an earlier publication. Restore
aborted the running replacement test and preserved the completed test and its
stored result. Cancel and Escape made no control writes. Replaying Restore did
not revive the aborted test.

This was a local browser rehearsal, not a Tart recording or human release
acceptance. Every shopper and order was invented. The test clock advanced
inside the local services; Shopify and decision-provider calls used controlled
stand-ins. The comparison showed uncertainty, not evidence of commercial lift.

### What the rehearsal established

| Step | Real screen and action | Evidence to keep with its take |
|---|---|---|
| Approve | Open the exact rendered request, inspect its candidate/default pages, and save the synthetic operator's review | Render request, exact source digest, saved review, and loaded page captures |
| Publish | Publish that reviewed source and read the selected version | Applied publication and current pointer; publishing and program launch remain separate |
| Read result | Launch the local measured run, calculate the sample, start the test, advance the disclosed test clock, finish observation, and prepare/read the saved comparison | Definition, run, source/result digests, counted simulated traffic, and excluded diagnostic traffic |
| Restore | Select the earlier applied publication, confirm Restore, and reload history | Current restored publication, aborted replacement test, and unchanged completed result |

The candidate's product page contains “Look over the routine first.” The saved
default page omits that section. Film that difference before saving the review.
The two publications in this rehearsal used equivalent treatment choices with
different identities. A stronger recording fixture should also make the
before/after publication difference visible. Do not present a version-identity
check as proof of a visibly different shopper experience.

### Setup delivered in the October 12 local run

The owned setup now freezes recorded Console and Storefront commits, installs
and checks their pinned dependencies, builds both copies, and starts its own
local PostgreSQL, Auth, inbox, renderer and storage. It supplies the explicit
synthetic-store mapping in the disposable copy. The served builds stay frozen.

Normal Store home → Preview → Page and Side by side navigation now works with
an exact, passed local renderer cutover record. Sections enumerates the current
published choices through its protected read contract. Missing merchant holds
remain **Unavailable**; the inventory does not create merchant approval.

The dedicated Tart guest is prepared with host-only networking and scoped local
service forwards. A protected API read verifies its synthetic store and role.
Native 4K Retina media is retained with a separate 1080p viewing copy. Decoding
and matching source receipts prove media validity. They do not accept the visible
scene: the first canary was rejected because a guest permission dialog covered it.
An adopted guest's base-image identity is declared, not independently verified.

### Remaining video work, in order

4. **Replace the old operator takes.** Existing 3.1 reviews a draft and explicitly
   avoids Publish. Existing 4.3 shows an earlier program report, not the saved
   section comparison. There is no publish or restore take. Record loaded
   preview/review, publication, the matured synthetic result, confirmation and
   refreshed restored history as separate, verifiable takes. A program off/on
   take does not demonstrate restoring a publication.
   Before re-recording any chapter, replace or parameterize every hosted URL,
   remote measurement query, Shopify sign-in/OTP flow and live control command
   with the owned local fixtures. The existing take scripts are reference only;
   do not execute their live paths under this local recording assignment.
5. **Make the story reproducible.** Use one named synthetic store, distinguish
   the synthetic operator and merchant/principal roles, freeze the input data,
   and reset through the owned fixture setup. Label accelerated test time.
   Keep “Mock — synthetic data” visible in scrolled and cropped shots. Never
   narrate synthetic comparison numbers as merchant revenue or measured lift.
6. **Retain and edit the footage.** The old take scripts name
   `~/Workspace/create/videos/aisles-walkthrough/takes`; that location is absent
   on this Mac. Check the other Mac before discarding or re-recording old takes.
   Missing footage does not authorize running the old live scripts; the local
   replacements above are a prerequisite for every new take.
   Keep new raw media, its checksum/size/duration, take identity and source
   receipts in a portable bundle. Then use the planned HyperFrames edit for
   captions, narration and the master/short cut. A take log is not playable media.

### Recording checks

Wait for the saved page to load before recording approval. After Restore,
wait for the confirmation to close and explicitly read current history before
capturing the final state. Both timing issues surfaced in this rehearsal and
were corrected in the local Console runner.

Before accepting each take, play its copied guest recording, confirm readable
text and the real pointer, and match the visible state to its saved source,
publication or result. Check the edited master and short cut against those takes.
Keep production changes, paid activation, credential changes and publication
of the finished videos on hold.

## Run the local demo and record a guest scene

Start from the Console checkout. `replay` prepares frozen source copies, installs
and checks each copy, starts its own local database/Auth/inbox, and runs the
synthetic approve, publish, saved-result and Restore journey. It retains earlier
data and receipts. Use a private output directory outside the checkout.

Run this from Console, substituting your private output path:

```
npm run demo:local -- replay --output-root /absolute/private/demo --hold-ms 1800000
```

The sibling Storefront checkout is discovered automatically. Use
`--storefront-source` for a deliberate alternative checkout. Dirty tracked source
requires a named `--console-commit` or `--storefront-commit`; snapshots do not
silently absorb unfinished edits. `prepare` and `status` use the same output
path. A lease prevents another preparation or replay from changing a serving
copy. Tests finish before the final build; the serving copy stays frozen.
Every replay checks the prepared source, dependency and served-build fingerprints.
Changed files are refused. Older prepared outputs without these fingerprints need
a new private output directory; retain their original data and receipts.

The accepted Linux renderer is `aisles-renderer:acceptance-4eff52c`, pinned to
`sha256:6a0a51576d6ee7d35f53f4cb87b266e7c566e06afbe9e05af87cfd2784e47cd7`.
If it is absent on another Mac, supply `--renderer-archive` with the retained
Docker image archive. Import is followed by the same digest check. This uses
the retained accepted renderer; it does not claim a rebuild from current source.

`manifest.json` names the exact commits, Core archive hashes, renderer identity,
local URLs and relative evidence files. Generated local keys and synthetic
session cookies remain in private files with mode `0600`. The manifest contains
no tokens. The current run's folder is named in `live-demo.status.json`; its
`live-demo.json` contains the fictional store ID and recording-session references.
While the app is serving, `serving-ready.json` binds the manifest, exact source
commits, prepared fingerprints and actual served Worker files. A recording
verifies those bindings and retains the serving-ready hash. Shutdown writes its
own final receipt with cleanup evidence; that later file is not readiness proof.
The comparison uses invented shoppers and orders and an accelerated test clock.

From Storefront, prepare the recording guest while that passing replay is held:

```
node docs/demo/takes/local-tart.mjs prepare --apply \
  --manifest /absolute/private/demo/manifest.json \
  --vm aisles-local-demo-20261011 --output /absolute/private/raw-takes \
  --image ghcr.io/cirruslabs/macos-tahoe-base@sha256:87f3aa5ce21b5c876268f233bdfecf38b4c2a8116fe9bbb718e714cbae187377
```

Use `--use-existing` only to adopt the dedicated guest you already own. Its declared base image is recorded as unverified on
adoption; Tart does not attest that guest's disk lineage. No guest
is overwritten or pruned. Preparation starts a stopped guest with host-only
networking. It provisions a signed Chrome application if needed, using only the
installed application bundle; no host profile, history or login is copied.
`--chrome-app` chooses that installed application explicitly.

`doctor` uses the same manifest, VM and output options. It measures an actual
capture and checks Chrome and the scoped tunnel. Configured display dimensions
alone do not prove capture dimensions. The original guest captured a 4K Retina
frame for a 1920×1080 layout. Recording retains that native MOV and produces a
separate 1080p viewing copy. A failed capture or genuine permission prompt remains
a gate; do not edit the TCC database. Auth reachability is labelled separately
from the protected signed-in read.

Recording adds a small, fixed “Mock — synthetic data” label with a real UTC
clock. The clock keeps a static guest screen updating so the native recorder
can finish. It sits outside the preview iframe and does not change the reviewed
artifact. It updates in place without a transition, including with reduced
motion, and disappears with the page or guest. It does not indicate recording
success. The simulated test still uses its separately disclosed accelerated clock.

The recorder runs in the foreground with a finite deadline. A failed command
stops only its saved native process, after matching that process to the exact
take. A passing receipt records the native exit, elapsed command time and helper
hashes. Both the raw MOV and viewing copy must preserve the requested duration.

For a loaded Preview scene, pass the current run's private synthetic session and
store ID from `live-demo.json`:

```
node docs/demo/takes/local-tart.mjs record \
  --manifest /absolute/private/demo/manifest.json \
  --vm aisles-local-demo-20261011 --output /absolute/private/raw-takes \
  --image-identity ghcr.io/cirruslabs/macos-tahoe-base@sha256:87f3aa5ce21b5c876268f233bdfecf38b4c2a8116fe9bbb718e714cbae187377 \
  --scene preview --seconds 8 \
  --session /absolute/private/demo/evidence/current-run/recording-session-principal.json \
  --scene-url http://127.0.0.1:18797/stores/current-store-id/preview
```

The project browser probe first proves an anonymous store read is rejected. It
then imports only the current rehearsal's synthetic session, verifies the store
and role through the protected API, and waits for the labelled page to load.
Guest-local browser automation stays in the dedicated recording profile. This
is a synthetic session handoff, not a recording of a human sign-in. The generated
fixture cookies are restricted to HTTP loopback; no production cookie or host
profile enters the guest.

Exactly three reverse forwards connect guest loopback to host loopback:
Console `18797`, Auth `55482`, and inbox `55483`. The database is not forwarded.
Raw media is streamed into the private output directory, fully decoded and
hashed. The receipt names its native dimensions, source commits, run, store,
role, scene and the viewing copy. Its visual acceptance stays pending until
playback or frame review confirms a readable, unobstructed scene. Inspect playback
before selecting a take.
A static loaded-scene canary does not demonstrate filmed pointer clicks.

To stop your owned demo, run `stop` with its output path in each checkout:

```
npm run demo:local -- stop --output-root /absolute/private/demo
node docs/demo/takes/local-tart.mjs stop --vm aisles-local-demo-20261011 --output /absolute/private/raw-takes
```

Stopping keeps database backups, the guest, raw takes and receipts. Old hosted
take scripts remain historical reference. Still to film: real pointer actions
for review/approval, publication, the saved comparison, confirmation and refreshed
restored history. Then assemble the 3–4 minute master and 60-second cut in the
planned HyperFrames edit. Production activation, paid providers, credential
changes and publication of finished videos remain held.

## Original master outline

A draft for the owner to redirect before any take is recorded. Target: a 3 to 4 minute master at 1080p, plus a 60-second cut. Narration is calm and plain, with captions. Every on-screen action is a real click by the guest's real pointer in the `aisles-demo` VM (see `reference-demo-vm-tart` in project memory).

**What the video claims, and what it does not.** It shows the loop working on three live reference stores: a shopper lands, the kit chooses what the page emphasizes within set limits, and every view and order is counted against a holdout. It does not show a result. All shoppers are simulated and no read has matured, so no lift number appears on screen. Shot 4.3 says so out loud.

Each shot lists what is on screen, the narration under it, and the check that proves the shot is true before it is used.

## 0. Open (10 s)

| Shot | On screen | Narration | Check before use |
|---|---|---|---|
| 0.1 | Title over the three store home pages, side by side: Kibble & Co., Kettlewick, Openhour Supply. | "Aisles lets a storefront rearrange itself for why a shopper came, and proves whether that helped." | All three answer 200 with their own title. |

## 1. The shopper (60 s)

Persona: the shopper, who never sees the kit. Store: Kettlewick, a kitchen and home store.

| Shot | On screen | Narration | Check before use |
|---|---|---|---|
| 1.1 | A fresh browser opens Kettlewick from a host-gift email link (`/?utm_source=email&utm_medium=email&utm_campaign=host-gift`). The first page is today's home page. The pointer clicks the logo; the home page now leads with "Give something that earns its place at the table." | "This shopper came from a host-gift email. Their first page is today's store. By their next click, it leans toward gifts." | The cookie's signed state reads `gifting` (probed 3 of 4 visits; the fourth was a holdout visitor). |
| 1.2 | A second fresh browser from a table-setting email (`utm_campaign=table-set`). After one click the hero reads "Make a kitchen and table feel ready for company." | "This one came from a table-setting campaign, so the store leads with pieces that build a set." | Signed state `furnishing` (4 of 4 probes). |
| 1.3 | A third fresh browser types the store address, with no campaign link. After one click: "Find a small reason to cook, gather, or rearrange." | "This one came in with no campaign at all, just looking for ideas." | Signed state `browsing`, confirmed from the take's own session row (observed so far only for a Google click-through, which the stores read as referrer `other` because they list placeholder search hosts; so it is not narrated as search). |
| 1.4 | The three adapted home pages side by side, with the hero, the featured shelf heading and the browse heading outlined. | "Same store, same moment, three arrangements: the lead line, the featured shelf and the way to browse all follow why they came." | Those three headings differ in the three pages' HTML (checked 2026-10-02). |
| 1.5 | A fourth window, labelled "holdout": today's page. | "One shopper in five keeps today's page. That comparison group is what makes the result honest later." | A control visitor renders the kit-off golden. |

The landings are taken from the simulator's per-intent campaign plans (`table-set`, `new-kitchen`, `host-gift`) and a no-campaign arrival. The model decides the state, so each take is checked in the console. A take whose state differs from the narration is re-shot or re-narrated, never relabelled.

## 2. The trade buyer (45 s)

Persona: a buyer at a café company. Store: Openhour Supply, the business-to-business archetype.

| Shot | On screen | Narration | Check before use |
|---|---|---|---|
| 2.1 | Openhour, signed out. The pointer clicks "Sign in". Shopify's own sign-in page appears; an email is entered. Cut over the one-time code. | "Business buyers sign in with the store's real Shopify account." | The owner types the one-time code in the VM window once; that browser profile is reused for later takes. |
| 2.2 | "Choose a company location": the pointer picks Market counter. | "They buy for a location, so they pick one." | The visit lands as a location unit in `measurement.exposures`. |
| 2.3 | Product page for Harbor 12 oz Hot Cups at $78.00 list. Add to bag. The bag shows $70.20 and "Showing your location's prices and terms." | "Prices come from that location's own price list in Shopify. The kit never sets a price." | The bag line is 10% under list, as Market counter's price list sets. |
| 2.4 | A simple overlay: three browsers, one company location. | "And because several people buy for one location, Aisles counts the location once, not each browser." | Doc 04, "Measurement unit for B2B", and the read's fold. |

## 3. The operator (50 s)

Persona: the agency strategist who runs the kit for several clients. Surface: the console.

| Shot | On screen | Narration | Check before use |
|---|---|---|---|
| 3.1 | Console, draft review: a new layout table compared with the live one, with each change listed. | "Every change starts as a draft the operator reviews." | The draft shown is a real stored draft. |
| 3.2 | Preview: the same page rendered for each intent state, switching between them. | "They can see each arrangement before any shopper does." | The preview renders without errors for each state. |
| 3.3 | Sessions, then one session: the signals it arrived with, the state chosen, and the pages it saw. | "When a page decision looks wrong, they can see exactly why it was made." | The session shown is from shot 1.1 or 2.2. |

## 4. The merchant lead (40 s)

Persona: the client's head of e-commerce, who approves the retainer and owns the brand.

| Shot | On screen | Narration | Check before use |
|---|---|---|---|
| 4.1 | A page with its zones outlined, beside the list of approved lines of copy. | "The kit only works inside zones the merchant agreed to, and only with copy their team approved." | The outlined zones match the page manifest; the copy matches the approved copy set. |
| 4.2 | Split screen: the operator turns the program off with one command; within a minute every store page returns to today's design. A clock counts the seconds. | "One switch turns it all off. Within a minute, every shopper sees today's store again." | Run on Kibble during the take; the kill-switch check in the release suite already proves the bound. The pause is recorded as an off period in the next report. |
| 4.3 | Reports: the split check and the order-rate line, labelled "simulated shoppers". | "Results are measured against the holdout on the client's own traffic. These numbers come from simulated shoppers, so they show the machinery, not a result." | The report shown is a real stored report. The label is on screen for the whole shot. |

## 5. The agency (30 s)

Personas: the agency developer and the agency principal.

| Shot | On screen | Narration | Check before use |
|---|---|---|---|
| 5.1 | Code: one zone wrapper around an existing storefront component, then the same kit in three very different stores. | "The agency registers its existing components once. The same kit runs a pet shop, a home store and a trade supplier." | The code shown is the real wrapper in this repository. |
| 5.2 | A store with the model switched off by the model-down preview: the page renders today's design without delay. | "If the decision service is slow or down, the page simply renders its default." | The model-down preview renders the kit-off golden. |

## 6. Close (10 s)

| Shot | On screen | Narration |
|---|---|---|
| 6.1 | The three stores again, then the Aisles name. | "Pages that fit why shoppers came, inside limits the merchant sets, measured honestly." |

## The 60-second cut

Shots 0.1, 1.4, 1.5, 2.3, 4.2, 4.3 and 6.1.

## Production notes

- **Capture:** each shot is a separate take in the VM: `screencapture -v -C` in the guest, with the real pointer moved by `cliclick` on eased paths. Take scripts are kept in `docs/demo/takes/` so any shot can be re-recorded alone.
- **Edit:** a HyperFrames composition adds titles, outlines, captions, narration and music.
- **Two things only the owner can do:** type the Shopify one-time code once for shot 2.1, and say yes to the kill switch running on Kibble during shot 4.2.
