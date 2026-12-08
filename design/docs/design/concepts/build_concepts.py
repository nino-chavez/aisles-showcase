#!/usr/bin/env python3
"""Builds the three merchant-page concepts from one claim set and one store mock.

Every concept carries the same claims, which were checked against the architecture package
(see the claim map at the top of sales/aisles-for-merchants.html). The concepts differ in
structure, and in type only where a concept's source of boldness needs it.

  A  Specimen: one large store page, switched by visit; all four visits visible at rest
  B  The map you approve: the merchant's approval objects lead the page
  C  Seven questions: the merchant's questions, answered in order

Run: python3 build_concepts.py   (writes sales-a-specimen.html, sales-b-map.html, sales-c-questions.html)
"""
import pathlib

OUT = pathlib.Path(__file__).resolve().parent

# ---------------------------------------------------------------- shared claims (vetted wording)
PROMISE = ("Aisles would give each kind of visit its own version of your page, built from your own sections "
           "and components, inside limits you approve, and measured against shoppers who keep today's page.")
MOCK_NOTE = ("Illustrative. A pet-supply home page at the widest setting, the only one that may hide or reorder "
             "sections. The header, footer and checkout never change, the yellow sections are the only places "
             "delivery and returns appear, and prices are examples.")
STEPS = [
    ("It reads the visit once",
     "On the first page of a visit, Aisles would place it in one intent state: deciding, comparing, hesitating, "
     "exploring or unclear. It reads signals such as the page the shopper landed on, where they came from, their "
     "device and what they searched for. The words of a search never leave your storefront, and an unclear visit "
     "gets today's page."),
    ("It uses a layout decided in advance",
     "For each kind of page and each intent state, the layout would be chosen ahead of time from your own "
     "components, checked against your rules and reviewed before it goes live. The page arrives complete, with no "
     "flicker, and no text is written on the spot."),
    ("It falls back to today's page",
     "If anything is slow or fails, that section shows what it shows today. Shoppers who have not agreed to "
     "tracking see today's page and are not counted."),
    ("It measures against a control group",
     "A share of visitors keeps today's page for the whole program. The two groups are compared once, on a date "
     "fixed before launch, so the result cannot be picked after the fact."),
]
YOU = {
    "map": ("Approve where it may act",
            "A one-page freedom map for each kind of page says which sections may change, and how much. "
            "Checkout never changes."),
    "words": ("Approve every word",
              "Only copy your team has approved would appear, each piece with a date by which you review it "
              "again. Prices and stock always come from your store."),
    "switch": ("Hold the switch",
               "One switch returns every page to today's version at the storefront's next refresh, a delay "
               "agreed with you and tested before launch."),
    "results": ("Read the results",
                "A monthly report compares shoppers who got Aisles with shoppers who kept today's page. Numbers "
                "for single sections come labeled “not causal”."),
    "launch": ("Before launch",
               "You sign a data agreement and run the audit's extraction in your own systems. Before Aisles "
               "goes live, you take part in a drill of the switch and a check that your pages with Aisles off "
               "match today's exactly."),
}
OPERATOR = [
    ("Tunes what signals mean for your catalog",
     "A return visit might mean “ready to reorder” in a category people restock and “still "
     "comparing” in a considered purchase. The operator says which, in plain words."),
    ("Reviews every layout before it goes live",
     "With a preview of each intent state's page and the reason for each section."),
    ("Can fix a section for one kind of visit",
     "When you want hesitating shoppers, say, to always see the same delivery and returns block, that section "
     "can be fixed for that state alone."),
    ("Traces any visit within five minutes",
     "What Aisles read, the state it chose, and what each section showed and why."),
    ("Switches off what isn't helping",
     "A section that looks flat can be switched off on its own, without touching the rest of the page. It is "
     "tested on its own only when your traffic can prove the result, and freedom widens one step at a time, "
     "after you approve the new map."),
]
NEVER = [
    "Write text while a page loads",
    "Use names, email addresses or the words a shopper typed",
    "Change your checkout",
    "Show an image that is not from your catalog or approved by you",
    "Show a section your freedom map does not allow",
    "Claim a result it has not measured",
]
AUDIT_INTRO = ("Before anything is installed, we would replay your recent visits to see whether intent is worth "
               "acting on in your store. The extraction runs in your own systems, and only a minimized file "
               "with no names, emails or search text leaves it.")
AUDIT_QS = [
    "Do the intent states convert differently in your store, by a clear gap set before we look at your data?",
    "Do they tell us more than the kind of page a shopper landed on?",
    "Does a person reading visits blind agree with how Aisles reads them?",
    "How long would your traffic take to prove a result?",
]
AUDIT_OUT = "You get a go or no-go, and a first freedom map to approve."
FIT = [
    "A headless storefront, for example on SvelteKit or Next.js. Theme-based stores are not supported in the "
    "first version.",
    "Visit history that can be rebuilt into sessions, so past visits can be replayed. Today that means Google "
    "Analytics 4 exporting to BigQuery; other sources can be added.",
    "Enough traffic for a control group to show a result within a pilot. The audit tells you how long.",
]
STATUS = ("Aisles is in development. This page describes its design as of September 2026, and details may "
          "change. Nothing here has been measured on a live store yet. The audit is how we would find out whether "
          "it fits yours.")
META = ('<div class="meta"><strong>Aisles</strong><span>For merchant e-commerce leads</span>'
        '<span>Design as of September 2026</span></div>')

# ---------------------------------------------------------------- the store mock (illustrative content)
VISITS = {
    "deciding": ("Deciding", "Knows what they want", "The product first, with nothing in the way"),
    "comparing": ("Comparing", "Weighing options", "Side by side first, then delivery and returns"),
    "hesitating": ("Hesitating", "Close but unsure", "Delivery and returns answered up front"),
    "exploring": ("Exploring", "Just looking", "Range and ideas, with no countdowns"),
}


def _ph(small=False):
    if small:
        return ('<div class="sec"><span class="sec-label">Hero</span><div class="ph"><div class="img"></div>'
                '<div><h4>Salmon and rice dry food</h4></div></div></div>')
    return ('<div class="sec"><span class="sec-label">Product hero</span><div class="ph"><div class="img"></div>'
            '<div><h4>Salmon and rice dry food, 24 lb</h4><div class="price">$64.99</div>'
            '<span class="btn">Add to cart</span></div></div></div>')


def _pg():
    tiles = [("Salmon and rice, 12 lb", "$38.99"), ("Turkey and oat, 24 lb", "$61.99"),
             ("Lamb and rice, 24 lb", "$63.49")]
    inner = "".join(f'<div class="tile"><div class="img"></div><b>{n}</b><i>{p}</i></div>' for n, p in tiles)
    return f'<div class="sec"><span class="sec-label">Product grid</span><div class="pg">{inner}</div></div>'


def _cmp():
    return ('<div class="sec"><span class="sec-label">Side by side</span><table class="cmp"><thead><tr>'
            '<th scope="col"><span class="sr">Measure</span></th><th scope="col">Salmon</th>'
            '<th scope="col">Turkey</th><th scope="col">Lamb</th></tr></thead><tbody>'
            '<tr><th scope="row">Protein</th><td>26%</td><td>24%</td><td>25%</td></tr>'
            '<tr><th scope="row">Per lb</th><td>$2.71</td><td>$2.58</td><td>$2.65</td></tr>'
            '</tbody></table></div>')


def _promise():
    return ('<div class="sec promise"><span class="sec-label">Delivery and returns</span>'
            '<p>Free delivery over $49 · Returns within 30 days</p></div>')


def _ed():
    return ('<div class="sec ed"><span class="sec-label">Editorial hero</span><div class="img"></div>'
            '<p>New this month: puzzle feeders and slow bowls</p></div>')


def _ct():
    return ('<div class="sec"><span class="sec-label">Category tiles</span><div class="ct"><span>Toys</span>'
            '<span>Treats</span><span>Beds</span><span>Grooming</span></div></div>')


PARTS = {
    "deciding": [_ph, _pg],
    "comparing": [_cmp, _promise, lambda: _ph(True)],
    "hesitating": [_ph, _promise, _pg],
    "exploring": [_ed, _ct],
}
URL = '<div class="shop-url"><span>yourstore.com</span></div>'
HEAD = '<div class="shop-head"><b>Your store</b><span>Dog · Cat · Treats · Toys</span><span>Cart</span></div>'
FOOT = '<div class="shop-foot"><span>Footer</span><span>Help · Returns · Contact</span></div>'


def shop(visit, attrs=""):
    name, who, what = VISITS[visit]
    label = f"Example store page for a {name.lower()} visit: {what.lower()}."
    body = "".join(p() for p in PARTS[visit])
    return (f'<div class="shop" role="img" aria-label="{label}"{attrs}>{URL}{HEAD}'
            f'<div class="shop-body">{body}</div>{FOOT}</div>')


MINI = {
    "deciding": ['<div class="sec"><div class="row tall"><i></i><i></i></div></div>',
                 '<div class="sec"><div class="row"><i></i><i></i><i></i></div></div>'],
    "comparing": ['<div class="sec"><div class="row"><i></i><i></i><i></i></div><div class="bar short"></div></div>',
                  '<div class="sec promise"><div class="bar"></div></div>',
                  '<div class="sec"><div class="bar short"></div></div>'],
    "hesitating": ['<div class="sec"><div class="row tall"><i></i><i></i></div></div>',
                   '<div class="sec promise"><div class="bar"></div></div>',
                   '<div class="sec"><div class="row"><i></i><i></i><i></i></div></div>'],
    "exploring": ['<div class="sec"><div class="row tall"><i></i></div><div class="bar short"></div></div>',
                  '<div class="sec"><div class="row"><i></i><i></i></div><div class="row"><i></i><i></i></div></div>'],
}


def mini(visit):
    return (f'<div class="shop mini" aria-hidden="true"><div class="shop-head"></div>'
            f'<div class="shop-body">{"".join(MINI[visit])}</div><div class="shop-foot"></div></div>')


# ---------------------------------------------------------------- the merchant's real objects
SCALE = ('<ol class="scale" aria-label="The four freedom settings">'
         + "".join(f'<li><b>{n}</b><span>{d}</span></li>' for n, d in [
             ("Fixed", "never changes"), ("Narrow", "one section may change"),
             ("Medium", "several may change"), ("Wide", "may also hide or reorder")])
         + '</ol>')
COPY_OBJ = ('<p class="obj"><q>Free delivery on orders over $49</q> <span class="chip">Approved</span> '
            '<span class="muted">review by 31 March</span></p>')
SWITCH_OBJ = ('<p class="obj"><span class="sw" aria-hidden="true"><span></span></span> '
              '<span><b>Aisles is on.</b> <span class="muted">Off returns every page to today’s.</span></span></p>')
REPORT_OBJ = ('<p class="obj"><span>Aisles against today’s page</span> <span class="chip quiet">not yet decided</span> '
              '<span class="muted">one read, on a date fixed before launch</span></p>')
MAP_ROWS = [("Home", 4, "Wide", "sections may be hidden or reordered"),
            ("Category page", 3, "Medium", "several sections may change"),
            ("Product page", 2, "Narrow", "one section may change"),
            ("Cart", 1, "Fixed", "never changes"),
            ("Checkout", 1, "Fixed", "never changes, always")]


def meter(n):
    dots = "".join('<i class="on"></i>' if k < n else "<i></i>" for k in range(4))
    return f'<span class="meter" aria-hidden="true">{dots}</span>'


# ---------------------------------------------------------------- shared CSS
FONTS = {
    "a": "family=Barlow:wght@400;500;600;700&family=Barlow+Condensed:wght@600;700",
    "b": ("family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Sans+Condensed:wght@500;600"
          "&family=IBM+Plex+Mono:wght@400;500"),
    "c": "family=Barlow:wght@400;500;600&family=Newsreader:opsz,wght@6..72,400;6..72,500",
}
DISPLAY = {"a": "'Barlow Condensed','Arial Narrow',sans-serif",
           "b": "'IBM Plex Sans Condensed','Arial Narrow',sans-serif",
           "c": "'Newsreader',Georgia,'Times New Roman',serif"}
BODY = {"a": "'Barlow',system-ui,-apple-system,'Segoe UI',sans-serif",
        "b": "'IBM Plex Sans',system-ui,-apple-system,'Segoe UI',sans-serif",
        "c": "'Barlow',system-ui,-apple-system,'Segoe UI',sans-serif"}
MONO = "'IBM Plex Mono',ui-monospace,Menlo,monospace"
DARK = ("color-scheme:dark;--ground:#101317;--surface:#181c22;--ink:#e6e9ed;--muted:#a3acb7;--line:#2a3038;"
        "--accent:#63c79f;--accent-soft:#163029;--shadow:0 1px 2px rgba(0,0,0,.5),0 12px 30px rgba(0,0,0,.35);"
        "--shop-bg:#f7f8f9;")
BASE = """
:root{--ground:#f4f5f7;--surface:#ffffff;--ink:#1a1f25;--muted:#59626d;--line:#e1e4e9;--accent:#176b4f;--accent-soft:#e2f0e9;
--shadow:0 1px 2px rgba(20,28,38,.06),0 10px 28px rgba(20,28,38,.08);
--shop-bg:#ffffff;--shop-ink:#1f252c;--shop-muted:#66707b;--shop-block:#f1f3f5;--shop-line:#e3e6ea;--shop-img:#dde3e0;--shop-promise:#f6dd86;--shop-btn:#1f252c;
--font-display:%DISPLAY%;--font-body:%BODY%;--font-mono:%MONO%}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){%DARK%}}
:root[data-theme="dark"]{%DARK%}
*,*::before,*::after{box-sizing:border-box}
body{background:var(--ground);color:var(--ink);font-family:var(--font-body);font-size:1.0625rem;line-height:1.55;margin:0;padding-inline:20px;padding-block:28px 72px}
h1,h2,h3,h4{margin:0;text-wrap:balance}
p,ol,ul,figure{margin:0}
.wrap{max-width:1120px;margin-inline:auto;display:grid;gap:80px}
.meta{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:.8rem;color:var(--muted)}
.meta strong{color:var(--ink);font-weight:600}
.muted{color:var(--muted)}
.note{font-size:.84rem;color:var(--muted);max-width:72ch}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:6px}
.chip{display:inline-block;border-radius:999px;padding:1px 9px;font-size:.78rem;font-weight:600;background:var(--accent-soft);color:var(--accent);white-space:nowrap}
.chip.quiet{background:var(--line);color:var(--ink)}
.obj{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;font-size:.92rem;padding-top:10px;border-top:1px solid var(--line)}
.obj q{font-weight:600}
.sw{display:inline-flex;align-items:center;justify-content:flex-end;width:38px;height:22px;border-radius:999px;background:var(--accent);padding:3px;flex:none}
.sw span{width:16px;height:16px;border-radius:50%;background:#fff}
.scale{list-style:none;padding:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.scale li{display:grid;gap:2px;padding-top:6px;border-top:3px solid var(--line)}
.scale li:nth-child(2){border-top-color:color-mix(in srgb,var(--accent) 35%,var(--line))}
.scale li:nth-child(3){border-top-color:color-mix(in srgb,var(--accent) 65%,var(--line))}
.scale li:nth-child(4){border-top-color:var(--accent)}
.scale b{font-size:.82rem}
.scale span{font-size:.78rem;color:var(--muted);line-height:1.3}
.meter{display:inline-flex;gap:3px;vertical-align:middle}
.meter i{width:8px;height:8px;border-radius:50%;background:var(--line)}
.meter i.on{background:var(--accent)}
@media (max-width:560px){body{font-size:1rem;padding-inline:16px}.wrap{gap:60px}.scale{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:10px}}
"""
SHOP_CSS = """
.shop{background:var(--shop-bg);color:var(--shop-ink);border-radius:12px;box-shadow:var(--shadow);overflow:hidden;font-family:var(--font-body);line-height:1.35}
.shop-url{padding:8px 12px;border-bottom:1px solid var(--shop-line);font-size:.7rem;color:var(--shop-muted)}
.shop-url span{background:var(--shop-block);border-radius:999px;padding:3px 10px}
.shop-head,.shop-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 12px;font-size:.68rem;color:var(--shop-muted);background:repeating-linear-gradient(135deg,transparent 0 6px,rgba(31,37,44,.045) 6px 12px)}
.shop-head b{color:var(--shop-ink);font-weight:700}
.shop-body{display:grid;gap:8px;padding:10px 12px}
.sec{background:var(--shop-block);border-radius:8px;padding:10px;display:grid;gap:8px}
.sec.promise{background:var(--shop-promise)}
.sec-label{font-size:.6rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--shop-muted)}
.sec.promise .sec-label{color:#5b4a14}
.img{background:var(--shop-img);border-radius:6px;aspect-ratio:1;position:relative}
.img::after{content:"";position:absolute;left:31%;right:31%;top:16%;bottom:12%;border-radius:5px 5px 3px 3px;background:linear-gradient(to bottom,#8fa69c 0 30%,#bccbc4 30% 100%)}
.ed .img::after{display:none}
.pg .img{aspect-ratio:4/3}
.ph{display:grid;grid-template-columns:64px 1fr;gap:10px;align-items:center}
.ph h4{font-size:.82rem;font-weight:600}
.ph .price{font-weight:700;font-size:.82rem;font-variant-numeric:tabular-nums}
.btn{display:inline-block;margin-top:4px;background:var(--shop-btn);color:#fff;border-radius:6px;padding:4px 9px;font-size:.68rem;font-weight:600}
.pg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.tile{display:grid;gap:3px;font-size:.66rem}
.tile b{font-weight:600}
.tile i{font-style:normal;font-variant-numeric:tabular-nums;color:var(--shop-muted)}
.cmp{width:100%;border-collapse:collapse;font-size:.68rem}
.cmp th,.cmp td{padding:3px 4px;border-bottom:1px solid var(--shop-line);font-weight:500;text-align:left}
.cmp td,.cmp th[scope=col]{text-align:right;font-variant-numeric:tabular-nums}
.cmp th[scope=col]{font-weight:600}
.promise p{font-size:.74rem;font-weight:600}
.ed p{font-weight:700;font-size:.84rem}
.ed .img{aspect-ratio:3/1}
.ct{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.ct span{background:var(--shop-bg);border-radius:6px;padding:8px;font-size:.7rem;font-weight:600}
.mini .shop-head,.mini .shop-foot{padding:5px}
.mini .shop-body{padding:6px;gap:5px}
.mini .sec{padding:6px;gap:5px;border-radius:5px}
.mini .bar{height:5px;border-radius:2px;background:var(--shop-img)}
.mini .sec.promise .bar{background:rgba(91,74,20,.35)}
.mini .bar.short{width:60%}
.mini .row{display:flex;gap:4px}
.mini .row i{flex:1;height:14px;border-radius:3px;background:var(--shop-img)}
.mini .row.tall i{height:24px}
"""


def head(key, title, css):
    base = (BASE.replace("%DISPLAY%", DISPLAY[key]).replace("%BODY%", BODY[key])
            .replace("%MONO%", MONO).replace("%DARK%", DARK))
    return (f'<title>{title}</title>\n'
            '<link rel="preconnect" href="https://fonts.googleapis.com">\n'
            '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n'
            f'<link rel="stylesheet" href="https://fonts.googleapis.com/css2?{FONTS[key]}&display=swap">\n'
            f'<style>{base}{SHOP_CSS}{css}</style>\n')


def items(pairs, cls="items"):
    return f'<div class="{cls}">' + "".join(f'<div><h3>{t}</h3><p>{d}</p></div>' for t, d in pairs) + '</div>'


def steps_html():
    return '<ol class="steps">' + "".join(f'<li><h3>{t}</h3><p>{d}</p></li>' for t, d in STEPS) + '</ol>'


def never_html():
    return '<ul class="never">' + "".join(f"<li>{n}</li>" for n in NEVER) + '</ul>'


def audit_cols():
    qs = "".join(f"<li>{q}</li>" for q in AUDIT_QS)
    fit = "".join(f"<li>{f}</li>" for f in FIT)
    return (f'<div class="cols"><div><h3>What it answers</h3><ol class="list">{qs}</ol>'
            f'<p class="out">{AUDIT_OUT}</p></div><div><h3>Is it a fit?</h3><ul class="list">{fit}</ul></div></div>')


# ================================================================ Concept A — Specimen
A_CSS = """
h1{font-family:var(--font-display);font-weight:700;font-size:clamp(2.6rem,3.4vw + 1.3rem,4.4rem);line-height:.98;letter-spacing:-.005em}
h2{font-family:var(--font-display);font-weight:600;font-size:clamp(2rem,1.6vw + 1.4rem,2.9rem);line-height:1.02}
h3{font-size:1.02rem;font-weight:600;line-height:1.3}
.hero{display:grid;gap:36px;align-items:start}
@media (min-width:980px){.hero{grid-template-columns:minmax(0,5fr) minmax(0,6fr)}}
.lede{font-size:1.2rem;color:var(--muted);max-width:44ch;margin-top:18px}
.pick{border:0;margin:30px 0 0;padding:0;min-width:0}
.pick legend{font-size:.85rem;color:var(--muted);padding:0;margin-bottom:10px}
.picks{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.picks input{position:absolute;opacity:0;width:1px;height:1px}
.picks label{display:grid;gap:8px;align-content:start;cursor:pointer;border-radius:12px;padding:8px}
.picks label .mini{height:112px;display:flex;flex-direction:column}
.picks label .mini .shop-body{flex:1;overflow:hidden}
.picks label b{font-size:.95rem;line-height:1.1}
.picks label small{font-size:.78rem;color:var(--muted);line-height:1.3}
.picks input:checked + label{background:var(--surface);box-shadow:var(--shadow)}
.picks input:checked + label b{color:var(--accent)}
.picks input:focus-visible + label{outline:2px solid var(--accent);outline-offset:2px}
.stage{display:grid;gap:14px}
.stage .shop,.stage .say{display:none}
.hero:has(#v-deciding:checked) [data-v=deciding],.hero:has(#v-comparing:checked) [data-v=comparing],
.hero:has(#v-hesitating:checked) [data-v=hesitating],.hero:has(#v-exploring:checked) [data-v=exploring]{display:block}
.say{font-size:1.05rem}
.say b{color:var(--accent)}
.stage .shop{font-size:1.18rem}
section{display:grid;gap:28px}
.intro{font-size:1.1rem;color:var(--muted);max-width:60ch;margin-top:10px}
.levers{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:34px 40px}
.levers > div{display:grid;gap:10px;align-content:start}
.levers p:not(.obj){color:var(--muted)}
.items{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:26px 40px}
.items > div{display:grid;gap:6px;border-top:1px solid var(--line);padding-top:14px}
.items p{color:var(--muted);font-size:.97rem}
.steps{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:30px 28px;counter-reset:s}
.steps li{display:grid;gap:8px;align-content:start}
.steps li::before{counter-increment:s;content:counter(s);font-family:var(--font-display);font-weight:700;font-size:2.4rem;line-height:1;color:var(--accent)}
.steps p{color:var(--muted);font-size:.97rem}
.never{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:0 40px}
.never li{padding-block:12px;border-top:1px solid var(--line)}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:30px 48px}
.cols h3{margin-bottom:10px}
.list{padding-left:1.2em;display:grid;gap:8px}
.out{margin-top:14px;font-weight:600}
footer{font-size:.9rem;color:var(--muted);max-width:78ch;border-top:1px solid var(--line);padding-top:18px}
@media (max-width:560px){.picks{grid-template-columns:repeat(2,minmax(0,1fr))}.stage .shop{font-size:1rem}}
"""


def concept_a():
    picks = "".join(
        f'<input type="radio" name="visit" id="v-{v}"{" checked" if v == "deciding" else ""}>'
        f'<label for="v-{v}">{mini(v)}<b>{VISITS[v][0]}</b><small>{VISITS[v][2]}</small></label>'
        for v in VISITS)
    frames = "".join(shop(v, f' data-v="{v}"') for v in VISITS)
    says = "".join(f'<p class="say" data-v="{v}"><b>{VISITS[v][0]}.</b> {VISITS[v][1]}. {VISITS[v][2]}.</p>'
                   for v in VISITS)
    levers = [(YOU["map"], SCALE), (YOU["words"], COPY_OBJ), (YOU["switch"], SWITCH_OBJ),
              (YOU["results"], REPORT_OBJ), (YOU["launch"], "")]
    levers_html = "".join(f'<div><h3>{t}</h3><p>{d}</p>{o}</div>' for (t, d), o in levers)
    body = f"""
<div class="wrap">
{META}
<header class="hero">
  <div>
    <h1>Your store, arranged for why each shopper came</h1>
    <p class="lede">{PROMISE}</p>
    <fieldset class="pick"><legend>One home page, four visits. Pick one to see its page.</legend>
      <div class="picks">{picks}</div>
    </fieldset>
  </div>
  <div class="stage">{frames}{says}<p class="note">{MOCK_NOTE}</p></div>
</header>
<section aria-labelledby="hands">
  <div><h2 id="hands">What stays in your hands</h2><p class="intro">You set the limits. Your Aisles operator works inside them.</p></div>
  <div class="levers">{levers_html}</div>
</section>
<section aria-labelledby="op">
  <h2 id="op">What your Aisles operator does</h2>
  {items(OPERATOR)}
</section>
<section aria-labelledby="how">
  <h2 id="how">How it would work</h2>
  {steps_html()}
</section>
<section aria-labelledby="never">
  <h2 id="never">What Aisles would never do</h2>
  {never_html()}
</section>
<section aria-labelledby="audit">
  <div><h2 id="audit">Start with an intent audit of your own visits</h2><p class="intro">{AUDIT_INTRO}</p></div>
  {audit_cols()}
</section>
<footer>{STATUS}</footer>
</div>
"""
    return head("a", "Aisles for Merchants", A_CSS) + body


# ================================================================ Concept B — The map you approve
B_CSS = """
h1{font-family:var(--font-display);font-weight:600;font-size:clamp(2.4rem,3vw + 1.3rem,4rem);line-height:1.02;letter-spacing:-.01em}
h2{font-family:var(--font-display);font-weight:600;font-size:clamp(1.8rem,1.4vw + 1.3rem,2.6rem);line-height:1.05}
h3{font-size:1rem;font-weight:600;line-height:1.3}
.hero{display:grid;gap:40px;align-items:center}
@media (min-width:980px){.hero{grid-template-columns:minmax(0,1fr) minmax(0,1.05fr)}}
.lede{font-size:1.18rem;color:var(--muted);max-width:46ch;margin-top:18px}
.doc{background:var(--surface);border-radius:12px;box-shadow:var(--shadow);padding:22px 24px;display:grid;gap:16px}
.doc figcaption{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
.doc .k{font-family:var(--font-display);font-size:1.35rem;font-weight:600}
.doc .s{font-family:var(--font-mono);font-size:.74rem;color:var(--muted)}
.map{width:100%;border-collapse:collapse;font-size:.92rem}
.map th{font-family:var(--font-mono);font-weight:500;font-size:.7rem;letter-spacing:.04em;color:var(--muted);text-align:left;padding:0 8px 8px 0;border-bottom:1px solid var(--line)}
.map td{padding:11px 8px 11px 0;border-bottom:1px solid var(--line);vertical-align:top}
.map tr:last-child td{border-bottom:0}
.map td:first-child{font-weight:600;white-space:nowrap}
.map .lvl{white-space:nowrap}
.map .lvl span{margin-left:6px;font-size:.86rem}
.map td:last-child{color:var(--muted)}
.sign{display:grid;grid-template-columns:auto 1fr auto 90px;gap:10px;align-items:end;font-family:var(--font-mono);font-size:.72rem;color:var(--muted)}
.sign i{border-bottom:1px solid var(--muted);height:1px}
.three{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:30px 40px}
.three > div{display:grid;gap:10px;align-content:start}
.three p:not(.obj){color:var(--muted)}
section{display:grid;gap:26px}
.intro{font-size:1.08rem;color:var(--muted);max-width:62ch;margin-top:10px}
.visits{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:22px}
.visits figure{display:grid;gap:12px;align-content:start}
.visits figcaption b{display:block}
.visits figcaption span{font-size:.9rem;color:var(--muted)}
.steps{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:26px 28px;counter-reset:s}
.steps li{display:grid;gap:8px;align-content:start;border-top:1px solid var(--line);padding-top:12px}
.steps li::before{counter-increment:s;content:counter(s,decimal-leading-zero);font-family:var(--font-mono);font-size:.8rem;color:var(--accent)}
.steps p{color:var(--muted);font-size:.96rem}
.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr));gap:40px 56px}
.items{display:grid;gap:18px}
.items > div{display:grid;gap:4px}
.items p{color:var(--muted);font-size:.96rem}
.never{list-style:none;padding:0;display:grid}
.never li{padding-block:11px;border-bottom:1px solid var(--line)}
.never li:first-child{border-top:1px solid var(--line)}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:30px 48px}
.cols h3{margin-bottom:10px}
.list{padding-left:1.2em;display:grid;gap:8px}
.out{margin-top:14px;font-weight:600}
footer{font-size:.9rem;color:var(--muted);max-width:78ch;border-top:1px solid var(--line);padding-top:18px}
@media (max-width:560px){.doc{padding:16px}.map td:last-child{display:none}.sign{grid-template-columns:auto 1fr}}
"""


def concept_b():
    rows = "".join(f'<tr><td>{p}</td><td class="lvl">{meter(n)}<span>{lvl}</span></td><td>{what}</td></tr>'
                   for p, n, lvl, what in MAP_ROWS)
    three = [("The words", YOU["words"][1], COPY_OBJ), ("The switch", YOU["switch"][1], SWITCH_OBJ),
             ("The proof", YOU["results"][1], REPORT_OBJ)]
    three_html = "".join(f'<div><h3>{t}</h3><p>{d}</p>{o}</div>' for t, d, o in three)
    visits = "".join(f'<figure>{shop(v)}<figcaption><b>{VISITS[v][0]}</b><span>{VISITS[v][2]}</span>'
                     f'</figcaption></figure>' for v in VISITS)
    body = f"""
<div class="wrap">
{META}
<header class="hero">
  <div>
    <h1>You decide where Aisles may act. It does the rest.</h1>
    <p class="lede">Aisles would give each kind of visit its own version of your page, built from your own sections and components, inside a map you approve, with words you approve and a switch you hold.</p>
  </div>
  <figure class="doc">
    <figcaption><span class="k">Freedom map</span><span class="s">Example store · for your approval</span></figcaption>
    <table class="map"><thead><tr><th scope="col">Page</th><th scope="col">Setting</th><th scope="col">What may change</th></tr></thead><tbody>{rows}</tbody></table>
    <div class="sign" aria-hidden="true"><span>Approved by</span><i></i><span>Date</span><i></i></div>
  </figure>
</header>
<section aria-labelledby="hold">
  <div><h2 id="hold">Three more things you hold</h2><p class="intro">Beyond the map, the words, the switch and the proof stay with you.</p></div>
  <div class="three">{three_html}</div>
</section>
<section aria-labelledby="visits">
  <div><h2 id="visits">Inside your map, each visit gets its own page</h2><p class="intro">{MOCK_NOTE}</p></div>
  <div class="visits">{visits}</div>
</section>
<section aria-labelledby="how">
  <h2 id="how">How it would decide</h2>
  {steps_html()}
</section>
<section class="pair">
  <div><h2 id="op">What your Aisles operator does</h2><div style="margin-top:22px">{items(OPERATOR)}</div></div>
  <div><h2 id="never">What Aisles would never do</h2><div style="margin-top:22px">{never_html()}</div></div>
</section>
<section aria-labelledby="audit">
  <div><h2 id="audit">Start with an intent audit of your own visits</h2><p class="intro">{AUDIT_INTRO} {YOU["launch"][1]}</p></div>
  {audit_cols()}
</section>
<footer>{STATUS}</footer>
</div>
"""
    return head("b", "Aisles for Merchants", B_CSS) + body


# ================================================================ Concept C — Seven questions
C_CSS = """
h1{font-family:var(--font-display);font-weight:500;font-size:clamp(2.5rem,3.2vw + 1.3rem,4.3rem);line-height:1.04;letter-spacing:-.015em}
h2{font-family:var(--font-display);font-weight:500;font-size:clamp(1.8rem,1.5vw + 1.3rem,2.7rem);line-height:1.08;letter-spacing:-.01em}
h3{font-size:1rem;font-weight:600;line-height:1.3}
.top{display:grid;gap:18px;max-width:60rem}
.lede{font-size:1.2rem;color:var(--muted);max-width:52ch}
.layout{display:grid;gap:48px}
@media (min-width:1000px){.layout{grid-template-columns:230px minmax(0,1fr);gap:64px}}
.index{align-self:start}
@media (min-width:1000px){.index{position:sticky;top:calc(env(safe-area-inset-top,0px) + 24px)}}
.index ol{list-style:none;padding:0;display:grid;gap:2px;counter-reset:q}
.index li{counter-increment:q}
.index a{display:grid;grid-template-columns:1.6em 1fr;gap:4px;padding:6px 0;color:var(--ink);text-decoration:none;font-size:.95rem;line-height:1.3}
.index a::before{content:counter(q);color:var(--accent);font-family:var(--font-display);font-size:1.1rem}
.index a:hover{color:var(--accent)}
.qs{display:grid;gap:72px;counter-reset:qq}
.qs > section{display:grid;gap:18px;scroll-margin-top:24px}
.qs h2::before{counter-increment:qq;content:counter(qq) ". ";color:var(--accent)}
.qs p{max-width:64ch}
.qs .muted{max-width:64ch}
.frames{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;margin-top:6px}
@media (max-width:560px){.frames{grid-template-columns:1fr}}
.frames figure{display:grid;gap:10px;align-content:start}
.frames figcaption b{display:block}
.frames figcaption span{font-size:.88rem;color:var(--muted)}
.states{display:flex;flex-wrap:wrap;gap:6px}
.items{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:22px 36px}
.items > div{display:grid;gap:5px}
.items p{color:var(--muted);font-size:.96rem}
.never{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:0 36px}
.never li{padding-block:11px;border-top:1px solid var(--line)}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:26px 40px}
.cols h3{margin-bottom:10px}
.list{padding-left:1.2em;display:grid;gap:8px}
.out{margin-top:14px;font-weight:600}
.pairs{display:grid;gap:20px}
.pairs > div{display:grid;gap:8px}
footer{font-size:.9rem;color:var(--muted);max-width:78ch;border-top:1px solid var(--line);padding-top:18px}
"""

C_QS = [("change", "What would it change on my site?"), ("decide", "How would it decide?"),
        ("wrong", "What if it gets something wrong?"), ("control", "What do I control?"),
        ("know", "How would I know it worked?"), ("never", "What would it never do?"),
        ("need", "What do you need from me?")]


def concept_c():
    index = "".join(f'<li><a href="#{k}">{q}</a></li>' for k, q in C_QS)
    frames = "".join(f'<figure>{shop(v)}<figcaption><b>{VISITS[v][0]}</b><span>{VISITS[v][2]}</span>'
                     f'</figcaption></figure>' for v in VISITS)
    states = "".join(f'<span class="chip quiet">{s}</span>' for s in
                     ["deciding", "comparing", "hesitating", "exploring", "unclear"])
    you = "".join(f'<div><h3>{YOU[k][0]}</h3><p class="muted">{YOU[k][1]}</p>{o}</div>'
                  for k, o in [("map", SCALE), ("words", COPY_OBJ), ("launch", "")])
    body = f"""
<div class="wrap">
{META}
<header class="top">
  <h1>What Aisles would do to your store, in seven questions</h1>
  <p class="lede">{PROMISE}</p>
</header>
<div class="layout">
  <nav class="index" aria-label="Questions"><ol>{index}</ol></nav>
  <div class="qs">
    <section id="change" aria-labelledby="h-change">
      <h2 id="h-change">{C_QS[0][1]}</h2>
      <p>Which of your own sections a page shows, and in what order, depending on why the shopper came.</p>
      <div class="frames">{frames}</div>
      <p class="note">{MOCK_NOTE}</p>
    </section>
    <section id="decide" aria-labelledby="h-decide">
      <h2 id="h-decide">{C_QS[1][1]}</h2>
      <p>{STEPS[0][1]}</p>
      <div class="states">{states}</div>
      <p>{STEPS[1][1]}</p>
    </section>
    <section id="wrong" aria-labelledby="h-wrong">
      <h2 id="h-wrong">{C_QS[2][1]}</h2>
      <p>{STEPS[2][1]}</p>
      <p>{YOU["switch"][1]}</p>
      {SWITCH_OBJ}
    </section>
    <section id="control" aria-labelledby="h-control">
      <h2 id="h-control">{C_QS[3][1]}</h2>
      <p>You set the limits. Your Aisles operator works inside them.</p>
      <div class="pairs">{you}</div>
      <h3 style="margin-top:12px">What your Aisles operator does inside those limits</h3>
      {items(OPERATOR)}
    </section>
    <section id="know" aria-labelledby="h-know">
      <h2 id="h-know">{C_QS[4][1]}</h2>
      <p>{STEPS[3][1]}</p>
      <p>{YOU["results"][1]}</p>
      {REPORT_OBJ}
    </section>
    <section id="never" aria-labelledby="h-never">
      <h2 id="h-never">{C_QS[5][1]}</h2>
      {never_html()}
    </section>
    <section id="need" aria-labelledby="h-need">
      <h2 id="h-need">{C_QS[6][1]}</h2>
      <p>{AUDIT_INTRO}</p>
      {audit_cols()}
    </section>
    <footer>{STATUS}</footer>
  </div>
</div>
</div>
"""
    return head("c", "Aisles for Merchants", C_CSS) + body


if __name__ == "__main__":
    for name, fn in [("sales-a-specimen.html", concept_a), ("sales-b-map.html", concept_b),
                     ("sales-c-questions.html", concept_c)]:
        (OUT / name).write_text(fn())
        print("wrote", name)
