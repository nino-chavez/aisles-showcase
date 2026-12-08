#!/usr/bin/env python3
"""Builds sales/aisles-for-merchants.html: concept A "Specimen" with the three grafts ADR-0013 records.

Claims and the store mock come from concepts/build_concepts.py, so the page says exactly what the
concepts said. Grafts, folded in by hand:
  - B's freedom-map table replaces A's four-step scale (flat, not carded; on phones every column stays and wraps instead of hiding)
  - a marked first step: one accent chip on the audit section, the page's only accent label
  - C's question index: a short list under the hero, linking to each section
Run: python3 build_merchant_page.py
"""
import importlib.util
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("concepts", HERE / "concepts" / "build_concepts.py")
k = importlib.util.module_from_spec(spec)
spec.loader.exec_module(k)
OUT = HERE.parent.parent / "sales" / "aisles-for-merchants.html"

# Claim map. The page is sales-support material for a merchant e-commerce lead; direction: ADR-0013.
# Every claim maps to the design it summarizes; rebuild the page when any of these change. It lives here,
# not in the page source, so prospects never receive internal notes.
# - Intent states, read once on the first page view; "unclear" gets today's page: ADR-0002 (hesitating added 2026-09-26, build plan O9)
# - Signals used (landing page, referrer, device, search facts; search text never leaves): ADR-0012, docs/05-intent-audit.md step E1, ADR-0002 data rules
# - Layouts decided ahead of time, checked, reviewed before going live; no content shift: ADR-0002
# - No text written while a page loads; only approved copy with review-by dates; prices and stock from the store: ADR-0003
# - Any failure shows today's section; one switch returns every page to today's: ADR-0001, ADR-0002
# - Kill-switch delay agreed with the merchant and drilled before launch (target still open, build plan O6): docs/03 "Kill switch"
# - Visitors without consent see today's page and are not tracked: ADR-0004 "Consent"
# - Control group for the whole program, one read at a date fixed before launch; report status "not yet decided": ADR-0004
# - Freedom map per page type; fixed/narrow/medium/wide; checkout always fixed: ADR-0001. The example rows are illustrative.
# - Freedom widens one level at a time with merchant approval: ADR-0006 (proposed)
# - Section numbers labeled "not causal"; zone switch; zone tests only when traffic allows: ADR-0004, operator/JOB-3
# - Operator tunes signal meanings (the return-visit example is the persona file's own hypothetical): operator/JOB-2, ADR-0002
# - Preview of each state's page with a reason per section: ADR-0002, ADR-0010 (proposed)
# - Fixing a section for one kind of visit (per-state pins): ADR-0012 (proposed; chosen by the owner 2026-09-26)
# - Trace any visit within five minutes: operator/JOB-1
# - Images only from the catalog or approved: ADR-0011 (proposed)
# - The example store: delivery and returns only for comparing and hesitating; nothing urgent for exploring; header, footer and
#   checkout fixed; reordering only because the page is at the widest setting; nothing implies purchase history; prices are examples
# - Audit: extraction in the merchant's own systems, through a source adapter (ADR-0009, amended 2026-09-27); minimized file; three checks; traffic check; go or no-go and a proposed
#   freedom map: docs/05-intent-audit.md, ADR-0009 (proposed). Thresholds set by the owner 2026-09-26 (O2), deliberately not
#   quoted because the numbers are assumed until two audits have run.
# - Before launch: data agreement, switch drill, default-page check: docs/05 "Data handling", ADR-0001 "Default-page equivalence"
# - Fit: headless storefronts first (ADR-0005, proposed); visit history that rebuilds into sessions, GA4 BigQuery first (ADR-0009, amended 2026-09-27); enough traffic (ADR-0004)
# - "Not yet measured on a live store" (header) and the footer: nothing has run on a live store; the audit is the first slice (docs/06)
# - Asking whoever shared the page for the audit: the audit is run for the merchant, not self-serve (docs/05-intent-audit.md)

# The page-level header line also says what has not been measured, so the caveat is not only in the footer
# (cold review of 730b0da1).
META = k.META.replace("<span>Design as of September 2026</span>",
                      "<span>Design as of September 2026</span><span>Not yet measured on a live store</span>")
assert META != k.META, "meta line not found"

# The index is the page's map: each section opens with its chapter number and question, in this order.
# Owner, 2026-09-26, twice (the second time about version 2): "there is no clear separation in the sales kit so
# it's hard to tell how to follow the page. we also do not talk about what we actually track in terms of
# reference/example signals and how they can be used to drive personalization and conversion".
ASKS = [("tracks", "What does it track?"),
        ("changes", "How does that change the page, and aim at an order?"),
        ("hands", "What would I control?"),
        ("op", "Who runs it day to day?"),
        ("how", "How would it decide?"),
        ("never", "What would it never do?"),
        ("audit", "What do you need from me?")]

# 01, what Aisles tracks: a reference of every shipped signal with an example value and what it can point toward.
# - Signals and their value sets: docs/02-functional-architecture.md "Signals that ship" (ADR-0012, proposed).
#   Each example is a value the signal can hold: page type and route template (never the product), counts
#   described in words (no bands quoted), the search's matched category and cue word (never the words typed),
#   the referrer as a class.
# - "Can point toward": 02's intent-state test sentences (deciding "heads for a specific product"; comparing
#   "weighing a few options"; hesitating "holding back over price, returns or delivery"; exploring "browsing for
#   range and ideas"). Signals with no single-state reading say "weighed with the others".
# - The first page sets the state results are measured on; later signals change later pages, never the group:
#   ADR-0002 ("Later reclassification changes what the shopper sees, but not their analysis group"), ADR-0004.
# - Orders match through a random cart token; no name, address or contact detail enters: ADR-0007. Consent:
#   ADR-0004 "Consent".
SIGNAL_GROUPS = [
    ("On the first page", "These would set the visit's intent state, and results are measured on this reading.", [
        ("The page the visit landed on", "A product page, read as its pattern: /dog-food/[product]",
         "Deciding, when it is a product page"),
        ("Where the visit came from", "A search engine, social media, an email, a campaign you tag such as "
         "“spring-sale”, or typed in", "Weighed with the others"),
        ("Device", "A phone", "Weighed with the others"),
        ("Time", "An evening, on a Tuesday", "Weighed with the others"),
        ("A site search", "Matched the category Puppy food and the cue word “compare”. The words typed stay in "
         "your storefront",
         "Comparing, with a cue word like “compare”; deciding, when it matches one category"),
    ]),
    ("Later in the visit", "These could change the pages that follow, never the group a shopper is measured in.", [
        ("Products viewed", "A few, all in one category", "Comparing"),
        ("Categories browsed", "Several", "Exploring"),
        ("Returns to the listing", "Back to the list more than once", "Comparing"),
        ("Long looks and quick exits", "One long look at a product", "Weighed with the others"),
        ("Cart adds and removals", "One item added, then removed", "Hesitating"),
        ("More searches", "Two more", "Weighed with the others"),
        ("Delivery or returns pages", "Opened your returns page", "Hesitating"),
    ]),
    ("To measure results", "Compared with shoppers who keep today's page.", [
        ("Which version each page showed, and why", "The home page, comparing version", "Not used to decide the page"),
        ("Whether the visit ended in an order", "Yes, an order of $64.99", "Not used to decide the page"),
    ]),
]
TRACKS_NOTE = ("Illustrative values. No single signal would decide: the decision model would read them together, "
               "and your operator would tune what they mean for your catalog. Orders would be matched to visits by a "
               "random token on the cart. Where your consent setup requires it, visitors who do not agree would see "
               "today's page and be left out of the results.")
# The one privacy sentence (cold review of ebb40386): the storefront reads a search to match it, so "never reads the
# words" was untrue; what holds is that the words, names and emails never reach Aisles.
PRIVACY = ("Aisles would never receive names, email addresses or the words typed into a search: your storefront "
           "matches a search to catalog categories and cue words, and only those leave it.")

# 02, from signals to a page and toward an order. What each change aims at, and how it is measured, are the
# shopper jobs' own statements and acceptance criteria (the research initiative, not included):
# JOB-1 deciding, "reach the product and buy without detours", measured by steps and time to add to cart against
# control; JOB-3 comparing and hesitating, "facts side by side and reassurance about returns and delivery",
# measured by comparison use and conversion; JOB-2 exploring, "range and ideas without being pushed", measured as
# no worse than control, so the page says it is not expected to lift conversion on its own. Rows are illustrative.
CHAIN = [("Reads", "Landed on a product page, from a search engine, on a phone, in the evening"),
         ("Places it", '<span class="state">Deciding</span>'),
         ("Shows", "The deciding version of each page it opens. On the home page, your product section first"),
         ("Aims at", "The cart, without detours"),
         ("Measures", "Steps and time to add to cart, against shoppers who keep today's page")]
VISIT_ROWS = [
    ("Deciding", "Landed on a product page from a search engine, or searched and matched one category",
     "Your product section first, with nothing in front of it",
     "Reaching the cart without detours. Measured by steps and time to add to cart"),
    ("Comparing", "Searched with the cue word “compare”; later, a few products viewed in one category",
     "A side-by-side section first, then delivery and returns",
     "Choosing with the facts side by side. Measured by use of the comparison, and by conversion"),
    ("Hesitating", "Landed on your delivery or returns page; later, an item added to the cart and then removed",
     "Delivery and returns right under the product",
     "Going ahead once delivery and returns are clear. Measured by conversion"),
    ("Exploring", "Landed on the home page from social media; later, several categories browsed",
     "Range and ideas first, with no countdowns",
     "Browsing without pressure. Measured as no worse than today on pages per visit and return visits; it is "
     "not expected to lift conversion on its own"),
    ("Unclear", "Too little to go on", "Nothing. The visit gets today's page", "None"),
]
CHANGES_NOTE = ("Illustrative. Every measure compares shoppers who got Aisles with shoppers who kept today's page, "
                "in the monthly report section 03 describes. The audit first checks, on your own past visits, whether "
                "these kinds of visit convert differently at all.")
# Step 1 no longer lists signals: sections 01 and 02 do.
STEPS = [("It reads the visit once",
          "On the first page of a visit, Aisles would place it in one intent state: deciding, comparing, "
          "hesitating, exploring or unclear, from the signals in section 01. An unclear visit gets today's "
          "page."),
         ("It uses a layout decided in advance",
          "For each kind of page and each intent state, the layout would be chosen ahead of time from your own "
          "components, checked against your rules and reviewed before it goes live. The page would arrive complete, "
          "with no flicker, and no text would be written on the spot."),
         ("It falls back to today's page",
          "If anything is slow or fails, that section would show what it shows today. Shoppers who have not agreed "
          "to tracking would see today's page and not be counted."),
         ("It measures against a control group",
          "A share of visitors would keep today's page for the whole program. The two groups would be compared "
          "once, on a date fixed before launch, so the result cannot be picked after the fact.")]
assert [t for t, _ in STEPS] == [t for t, _ in k.STEPS]
assert k.STEPS[0][0] == "It reads the visit once"

# Fix pass after the cold and conformance reviews of 730b0da1 (records in docs/evidence/screen-reviews/):
# the selected visit is the same light card as the store frame in both themes (DIRECTION.md "One card style");
# on phones the four thumbnails sit in one row, so the chosen visit's page starts in the first screen; the
# operator items align to the top; the setting dots keep their row; the line under the frame names what
# changes only where the thumbnails are too small to caption.
FINAL_CSS = """
.asks{display:grid;gap:10px;margin-top:-24px}
.asks p{font-size:.85rem;color:var(--muted)}
.asks ol{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:8px 30px;counter-reset:a}
.asks li{counter-increment:a}
.asks a{display:inline-flex;gap:8px;align-items:baseline;color:var(--ink);text-decoration:none;font-weight:500;padding-block:4px}
.asks a::before{content:counter(a);font-family:var(--font-display);font-weight:700;font-size:1.15rem;color:var(--accent)}
.asks a:hover{color:var(--accent);text-decoration:underline;text-underline-offset:3px}
section{scroll-margin-top:24px}
.levers > .wide{grid-column:1/-1;display:grid;gap:18px 56px;align-items:start}
@media (min-width:900px){.levers > .wide{grid-template-columns:minmax(0,4fr) minmax(0,7fr)}}
.lever-text{display:grid;gap:10px}
.mapfig{display:grid;gap:4px}
.map-head{display:flex;justify-content:space-between;align-items:baseline;gap:6px 14px;flex-wrap:wrap}
.map-head b{font-family:var(--font-display);font-size:1.35rem;font-weight:600}
.map-head span{font-size:.82rem;color:var(--muted)}
.map{width:100%;border-collapse:collapse;font-size:.95rem;margin-top:6px}
.map th{font-size:.78rem;font-weight:600;color:var(--muted);text-align:left;padding:0 12px 8px 0;border-bottom:1px solid var(--line)}
.map td{padding:10px 12px 10px 0;border-bottom:1px solid var(--line);vertical-align:top}
.map td:first-child{font-weight:600;white-space:nowrap}
.map .lvl{white-space:nowrap}
.map .lvl-name{margin-left:7px}
.map td:last-child{color:var(--muted)}
.sign{display:grid;grid-template-columns:auto 1fr auto 96px;gap:10px;align-items:end;font-size:.8rem;color:var(--muted);margin-top:14px}
.sign i{border-bottom:1px solid var(--muted);height:1px}
@media (min-width:900px){.levers{grid-template-columns:repeat(2,minmax(0,1fr))}}
.steps li::before{color:var(--ink)}
.asks a::before{color:var(--muted)}
.meter i{background:transparent;border:1.5px solid var(--muted)}
.meter i.on{background:var(--accent);border-color:var(--accent)}
:root{--card-accent:#176b4f}
.items > div{align-content:start}
.say-what{display:none}
.ask{font-size:1.15rem;font-weight:600;max-width:60ch}
.picks input:checked + label{background:var(--shop-bg);color:var(--shop-ink)}
.picks input:checked + label b{color:var(--card-accent)}
.picks input:checked + label small{color:var(--shop-muted)}
@media (max-width:560px){
 .wrap{gap:56px}
 .asks{margin-top:-12px}
 .picks{grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
 .picks label{padding:4px;gap:5px}
 .picks label .mini{height:76px}
 .picks label b{font-size:.75rem}
 .picks label small{display:none}
 .picks .mini .shop-head,.picks .mini .shop-foot{padding:3px}
 .picks .mini .shop-body{padding:4px;gap:3px}
 .picks .mini .sec{padding:4px;gap:3px}
 .picks .mini .row i{height:8px}
 .picks .mini .row.tall i{height:12px}
 .say-what{display:inline}
 .map{font-size:.9rem}
 .map .lvl{white-space:normal}
 .map .lvl-name{display:block;margin:3px 0 0}
 .sign{grid-template-columns:auto 1fr}
}
"""

# Separation (owner feedback, 2026-09-26): sections alternate between the ground and a white band that runs
# edge to edge, and each opens with its number and question from the index. Bands are not boxes: no radius,
# border or visible shadow. The white paints past the page gutter with a spread shadow clipped to the band's
# height, so it never widens the layout (a negative margin overshot the phone gutter by 4 px). A band is a block,
# not a grid: a centred grid item shrinks to its content, which narrowed the list-only sections. The index lays out as a grid so all six questions read as one list.
BANDS_CSS = """
.asks ol{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:4px 32px}
.asks a{font-size:1.02rem}
.asks a span{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:4px;text-decoration-color:color-mix(in srgb,var(--muted) 50%,transparent)}
.asks a:hover{text-decoration:none}
.asks a:hover span{text-decoration-color:currentColor}
.ask{font-family:var(--font-display);font-size:1.7rem;font-weight:600;line-height:1.15;max-width:none}
.sign{font-size:.9rem;font-weight:600;color:var(--ink);margin-top:18px}
.sign i{border-bottom:1.5px solid var(--ink)}
.sign-note{font-size:.8rem;color:var(--muted);margin-top:6px}
.bands{margin-top:64px}
section.band{scroll-margin-top:0}
.band{padding-block:56px;display:block}
.band.lift{background:var(--surface);box-shadow:0 0 0 100vmax var(--surface);clip-path:inset(0 -100vmax)}
.band > .inner{max-width:1120px;margin-inline:auto;display:grid;gap:30px;min-width:0}
.sec-head{display:grid;gap:10px;justify-items:start}
.eyebrow{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;font-size:.95rem;color:var(--muted)}
.eyebrow b{font-family:var(--font-display);font-weight:700;font-size:1.6rem;line-height:1;color:var(--ink)}
.eyebrow .chip{font-size:.8rem;align-self:center}
.foot{margin-top:36px}
.sub{font-family:var(--font-display);font-weight:600;font-size:1.45rem;line-height:1.1}
.part{display:grid;gap:16px}
.reads-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:24px 40px}
.reads-cols > div{display:grid;gap:8px;align-content:start;border-top:1px solid var(--line);padding-top:14px}
.reads-cols h4{margin:0;font-size:1.02rem;font-weight:600}
.reads-cols .when{font-size:.9rem;color:var(--muted)}
.reads-cols .list{gap:4px;font-size:.97rem}
.visits{display:grid;grid-template-columns:minmax(104px,.62fr) minmax(0,1.45fr) minmax(0,1.3fr) minmax(0,.85fr);column-gap:24px}
.visits .v-head,.visits .v-row{display:grid;grid-column:1/-1;grid-template-columns:subgrid;padding-block:12px;border-bottom:1px solid var(--line)}
.visits .v-head{font-size:.78rem;font-weight:600;color:var(--muted);padding-top:0}
.visits h4{margin:0;font-size:1rem;font-weight:600}
.visits dl{display:grid;grid-column:2/-1;grid-template-columns:subgrid;margin:0}
.visits dt{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.visits dd{margin:0}
.visits dd.sig{color:var(--muted)}
.visits dd.step{font-weight:600}
.visits .v-row.quiet h4,.visits .v-row.quiet dd{color:var(--muted);font-weight:400}
@media (max-width:760px){
 .visits{grid-template-columns:minmax(0,1fr)}
 .visits .v-head{display:none}
 .visits .v-row,.visits dl{grid-template-columns:minmax(0,1fr);grid-column:auto}
 .visits dl{gap:2px}
 .visits dt{position:static;width:auto;height:auto;overflow:visible;clip-path:none;white-space:normal;font-size:.76rem;font-weight:600;color:var(--muted);margin-top:6px}
 .visits dd{font-size:.97rem}
}
@media (max-width:560px){
 .bands{margin-top:44px}
 .band{padding-block:40px}
}
"""


# Version 3 (owner's second note, 2026-09-26). Section breaks now outrank everything inside a section: chapter
# numbers 01-07 that match the index, a grey tone band that differs visibly from white (1.17:1, where v2's pair was
# 1.09:1), and no item-level rules inside sections, so space groups items and rules stay on table rows and the
# merchant's objects only. The step numbers shrink so they never compete with the chapter numbers.
V3_CSS = """
:root{--band:#eceff2}
:root[data-theme="dark"]{--band:#0b0e12}
.band.lift{background:var(--surface);box-shadow:0 0 0 100vmax var(--surface);clip-path:inset(0 -100vmax)}
.band.tone{background:var(--band);box-shadow:0 0 0 100vmax var(--band);clip-path:inset(0 -100vmax)}
.sec-head{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:24px;align-items:start}
.sec-head .num{margin:0;font-family:var(--font-display);font-weight:700;font-size:clamp(2.8rem,2vw + 2rem,4.2rem);line-height:.8;color:var(--muted)}
.sec-head .t{display:grid;gap:8px;justify-items:start}
.sec-head .q{margin:0;display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:.95rem;color:var(--muted)}
.sec-head .q .chip{font-size:.8rem}
.asks a::before{content:counter(a,decimal-leading-zero)}
.items > div{border-top:0;padding-top:0}
.items{row-gap:30px}
.never{gap:12px 40px}
.never li{border-top:0;padding:0 0 0 1.1em;position:relative}
.never li::before{content:"";position:absolute;left:0;top:.72em;width:.5em;height:2px;background:var(--muted)}
.steps li::before{font-size:1.25rem;color:var(--muted)}
.group{display:grid;gap:4px}
.group + .group{margin-top:26px}
.group h3{font-family:var(--font-display);font-weight:600;font-size:1.45rem;line-height:1.1}
.group .when{font-size:.92rem;color:var(--muted);margin-bottom:6px}
.rtable{display:grid;column-gap:24px}
.rtable.sig{grid-template-columns:minmax(150px,1fr) minmax(0,1.6fr) minmax(0,1.05fr)}
.rtable.visits{grid-template-columns:minmax(96px,.55fr) minmax(0,1.3fr) minmax(0,1.15fr) minmax(0,1.3fr)}
.rtable .r-head,.rtable .r-row{display:grid;grid-column:1/-1;grid-template-columns:subgrid;padding-block:10px;border-bottom:1px solid var(--line)}
.rtable .r-head{font-size:.78rem;font-weight:600;color:var(--muted);padding-top:0}
.rtable h4{margin:0;font-size:.98rem;font-weight:600}
.rtable dl{display:grid;grid-column:2/-1;grid-template-columns:subgrid;margin:0}
.rtable dt{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.rtable dd{margin:0}
.rtable.sig dd:last-of-type,.rtable.visits dd:first-of-type{color:var(--muted)}
.rtable .r-row.quiet h4,.rtable .r-row.quiet dd{color:var(--muted);font-weight:400}
.chain{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:18px 30px}
.chain li{display:grid;gap:6px;align-content:start;position:relative}
.chain li + li::before{content:"→";position:absolute;left:-22px;top:0;color:var(--muted)}
.chain b{font-size:.78rem;font-weight:600;color:var(--muted)}
.chain .state{color:var(--ink);font-weight:700}
@media (max-width:900px){
 .chain{grid-template-columns:minmax(0,1fr);gap:10px}
 .chain li + li::before{content:none}
 .chain li{grid-template-columns:5.5em minmax(0,1fr);gap:10px}
}
@media (max-width:760px){
 .rtable.sig,.rtable.visits{grid-template-columns:minmax(0,1fr)}
 .rtable .r-head{display:none}
 .rtable .r-row,.rtable dl{grid-template-columns:minmax(0,1fr);grid-column:auto}
 .rtable dl{gap:2px}
 .rtable dt{position:static;width:auto;height:auto;overflow:visible;clip-path:none;white-space:normal;font-size:.76rem;font-weight:600;color:var(--muted);margin-top:6px}
 .rtable dd{font-size:.97rem}
 .rtable.sig dl{grid-template-columns:7.2em minmax(0,1fr);column-gap:10px;row-gap:4px;margin-top:4px}
 .rtable.sig dt{margin-top:0;padding-top:2px}
}
@media (max-width:560px){
 .sec-head{grid-template-columns:minmax(0,1fr);row-gap:8px}
 .sec-head .num{font-size:2.6rem}
}
"""


def map_table():
    rows = "".join(f'<tr><td>{p}</td><td class="lvl">{k.meter(n)}<span class="lvl-name">{lvl}</span></td><td>{what}</td></tr>'
                   for p, n, lvl, what in k.MAP_ROWS)
    return ('<figure class="mapfig"><div class="map-head"><b>Freedom map</b>'
            '<span>Example store · for your approval</span></div>'
            '<table class="map"><thead><tr><th scope="col">Page</th><th scope="col">Setting</th>'
            f'<th scope="col">What may change</th></tr></thead><tbody>{rows}</tbody></table>'
            '<div class="sign" aria-hidden="true"><span>Approved by</span><i></i><span>Date</span><i></i></div>'
            '<p class="sign-note">Shown as an example. You would approve your own map before anything changes.</p>'
            '</figure>')


NUM = {sid: f"{i + 1:02d}" for i, (sid, _) in enumerate(ASKS)}
# The shared copy restated in "would", as the brief requires for everything the system does (cold review of
# ebb40386 found present tense in sections 01-04). The concepts keep their own text.
YOU = dict(k.YOU)
YOU["switch"] = ("Hold the switch", "One switch would return every page to today's version at the storefront's "
                 "next refresh, a delay agreed with you and tested before launch.")
YOU["results"] = ("Read the results", "A monthly report would compare shoppers who got Aisles with shoppers who "
                  "kept today's page. Numbers for single sections would come labeled “not causal”.")
YOU["launch"] = ("Before launch", "You would sign a data agreement and run the audit's extraction in your own "
                 "systems. Before Aisles goes live, you would take part in a drill of the switch and a check that "
                 "your pages with Aisles off match today's exactly.")
assert k.YOU["words"][1].startswith("Only copy your team has approved would appear")
OPERATOR = [
    ("Tune what signals mean for your catalog",
     "A return visit might mean “ready to reorder” in a category people restock and “still comparing” in a "
     "considered purchase. The operator would say which, in plain words."),
    ("Review every layout before it goes live", "With a preview of each intent state's page and the reason for each section."),
    ("Fix a section for one kind of visit",
     "When you want hesitating shoppers, say, to always see the same delivery and returns block, that section could "
     "be fixed for that state alone."),
    ("Trace any visit within five minutes", "What Aisles read, the state it chose, and what each section showed and why."),
    ("Switch off what isn't helping",
     "A section that looks flat could be switched off on its own, without touching the rest of the page. It would be "
     "tested on its own only when your traffic can prove the result, and freedom would widen one step at a time, "
     "after you approve the new map."),
]
assert len(OPERATOR) == len(k.OPERATOR)
NEVER = [n.replace("Use names, email addresses or the words a shopper typed",
                   "Receive names, email addresses or the words a shopper typed") for n in k.NEVER]
assert NEVER != k.NEVER
MOCK_NOTE = ("Illustrative. A pet-supply home page at the widest setting, the only one that may hide or reorder "
             "sections. The header, footer and checkout never change, and prices are examples. In the comparing "
             "and hesitating versions, the yellow sections are the only places delivery and returns appear.")
# The switch is drawn as an example, like the copy and report lines (cold review of 6512513c)
SWITCH_OBJ = k.SWITCH_OBJ.replace("Off returns every page to today’s.", "Off returns every page to today’s. Shown as an example.")
assert SWITCH_OBJ != k.SWITCH_OBJ, "switch text not found"


def band(sid, heading, inner, intro="", tone=False, tag=""):
    """One section: a band that runs edge to edge and opens like a chapter, with its number, its question from
    the index, and its title. Bands alternate white and a grey tone."""
    return (f'<section id="{sid}" class="band {"tone" if tone else "lift"}" aria-labelledby="h-{sid}"><div class="inner">'
            f'<div class="sec-head"><p class="num" aria-hidden="true">{NUM[sid]}</p><div class="t">'
            f'<p class="q"><span>{dict(ASKS)[sid]}</span>{tag}</p>'
            f'<h2 id="h-{sid}">{heading}</h2>{intro}</div></div>\n{inner}\n</div></section>\n')


def rows_html(cls, cols, rows, quiet=()):
    """A reference list drawn as a table on wide screens and as labelled rows on phones. Row names are h4."""
    head = '<div class="r-head" aria-hidden="true">' + "".join(f"<span>{c}</span>" for c in cols) + "</div>"
    body = "".join(
        f'<div class="r-row{" quiet" if r[0] in quiet else ""}" role="listitem"><h4>{r[0]}</h4><dl>'
        + "".join(f"<dt>{c}</dt><dd>{v}</dd>" for c, v in zip(cols[1:], r[1:])) + "</dl></div>" for r in rows)
    return f'<div class="rtable {cls}" role="list">{head}{body}</div>'


def tracks_html():
    groups = "".join(f'<div class="group"><h3>{t}</h3><p class="when">{w}</p>'
                     f'{rows_html("sig", ["Signal", "Example", "Can point toward"], rs)}</div>'
                     for t, w, rs in SIGNAL_GROUPS)
    return f'{groups}<p class="note">{TRACKS_NOTE}</p>'


def changes_html():
    chain = ('<ol class="chain">' + "".join(f"<li><b>{k_}</b><span>{v}</span></li>" for k_, v in CHAIN) + "</ol>")
    visits = rows_html("visits", ["Visit", "Example signals", "What changes on the example home page",
                                  "What it aims at, and how it is measured"], VISIT_ROWS, quiet=("Unclear",))
    return (f'<div class="part"><h3 class="sub">One visit, end to end</h3>{chain}'
            f'<p class="note">Illustrative.</p></div>'
            f'<div class="part"><h3 class="sub">What each kind of visit gets</h3>{visits}'
            f'<p class="note">{CHANGES_NOTE}</p></div>')


def page():
    V = k.VISITS
    picks = "".join(
        f'<input type="radio" name="visit" id="v-{v}"{" checked" if v == "deciding" else ""}>'
        f'<label for="v-{v}">{k.mini(v)}<b>{V[v][0]}</b><small>{V[v][2]}</small></label>' for v in V)
    frames = "".join(k.shop(v, f' data-v="{v}"') for v in V)
    # The thumbnail already carries what changes; the line under the frame repeats it only on phones,
    # where the thumbnails are too small for captions.
    says = "".join(f'<p class="say" data-v="{v}"><b>{V[v][0]}.</b> {V[v][1]}.'
                   f'<span class="say-what"> {V[v][2]}.</span></p>' for v in V)
    asks = "".join(f'<li><a href="#{a}"><span>{q}</span></a></li>' for a, q in ASKS)
    t, d = YOU["map"]
    levers = (f'<div class="wide"><div class="lever-text"><h3>{t}</h3><p>{d}</p></div>{map_table()}</div>'
              + "".join(f'<div><h3>{YOU[key][0]}</h3><p>{YOU[key][1]}</p>{obj}</div>'
                        for key, obj in [("words", k.COPY_OBJ), ("switch", SWITCH_OBJ),
                                         ("results", k.REPORT_OBJ), ("launch", "")]))
    steps = '<ol class="steps">' + "".join(f'<li><h3>{t}</h3><p>{d}</p></li>' for t, d in STEPS) + '</ol>'
    audit_intro = f'<p class="intro">{k.AUDIT_INTRO}</p>'
    first_step = '<span class="chip">The first step</span>'
    sections = "".join([
        band("tracks", "What Aisles tracks", tracks_html(),
             intro='<p class="intro">Aisles would read a few facts about each visit: where it came from, where '
                   f'it landed and what it looks for. {PRIVACY}</p>'),
        band("changes", "From signals to a page, and toward an order", changes_html(), tone=True,
             intro='<p class="intro">Each intent state would get a version of your page built for that kind of '
                   'visit, aimed at the next step that visit needs. A visit keeps its state from page to page, so '
                   'every page it opens shows that state\'s version, within what your freedom map allows there. '
                   'Whether it helps would be measured against shoppers who keep today\'s page.</p>'),
        band("hands", "What stays in your hands", f'<div class="levers">{levers}</div>',
             intro='<p class="intro">You would set the limits. Your Aisles operator would work inside them.</p>'),
        band("op", "What your Aisles operator would do", k.items(OPERATOR), tone=True),
        band("how", "How it would work", steps),
        band("never", "What Aisles would never do",
             '<ul class="never">' + "".join(f"<li>{n}</li>" for n in NEVER) + "</ul>", tone=True),
        band("audit", "Start with an intent audit of your own visits",
             k.audit_cols() + '<p class="ask">To start an audit, ask whoever shared this page with you.</p>',
             intro=audit_intro, tag=first_step),
    ])
    body = f"""
<div class="wrap">
{META}
<header class="hero">
  <div>
    <h1>Your store, arranged for why each shopper came</h1>
    <p class="lede">{k.PROMISE}</p>
    <fieldset class="pick"><legend>One home page, four visits. Pick one to see its page.</legend>
      <div class="picks">{picks}</div>
    </fieldset>
  </div>
  <div class="stage">{frames}{says}<p class="note">{MOCK_NOTE}</p></div>
</header>
<nav class="asks" aria-label="Questions this page answers"><p>This page answers</p><ol>{asks}</ol></nav>
</div>
<div class="bands">
{sections}</div>
<div class="wrap foot"><footer>{k.STATUS}</footer></div>
"""
    head = k.head("a", "Aisles for Merchants", k.A_CSS + FINAL_CSS + BANDS_CSS + V3_CSS)
    # Light for every viewer: the dark palette applies only when a viewer explicitly picks dark in the
    # artifact viewer, never from the system setting (owner, 2026-09-26; see DIRECTION.md "Theme").
    media_dark = '@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){' + k.DARK + '}}'
    if head.count(media_dark) != 1:
        raise SystemExit("dark media block not found")
    head = head.replace(media_dark, "")
    return head + body


if __name__ == "__main__":
    OUT.write_text(page())
    print("wrote", OUT)
