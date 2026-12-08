# Experience brief — Aisles merchant page

**Design intent:** `rethink`, set by the owner on 2026-09-26 ("rethink the design of this sales kit"). The first draft, `sales/aisles-for-merchants.html` as of that day, is the control, rendered and captured like the concepts. It never shipped, so no cold review of a shipped build is owed (judged-screen pattern § 2c, step 1); the control's captures stand in for it.

**What the page is.** One page that sales support can send or show a merchant e-commerce lead. It explains what Aisles would do, how it would do it, and what the merchant does and controls. Every claim comes from the architecture package; the source file carries the claim-to-source map.

## The job, in five questions

1. **What is happening right now?** Someone is proposing to let software rearrange the merchant's storefront pages by why each shopper came. The merchant is deciding whether that is safe and worth a first look.
2. **What is next?** Agree to an intent audit of their own past visits, or decline. An audit needs a signed data agreement and one extraction run in their own systems (GA4 BigQuery is the first supported source; amended 2026-09-27).
3. **Who is involved?** The merchant e-commerce lead reads it. Their analytics owner runs the query. Their copy team approves wording. The Aisles operator runs the service. A colleague in legal or analytics may get the page forwarded without the call.
4. **When and where is it read?** After or before a sales call, as a shared link. Mostly at a desk; sometimes on a phone between meetings; sometimes by someone who never heard the pitch.
5. **What can the reader do from here?** Understand the mechanism, see their own levers, judge the risk, and ask for an audit. The page has no form and no link target; the ask goes back to whoever sent it.
6. **What does Aisles read, and how does that become a different page?** Added 2026-09-26 by the owner: "we also do not talk about what we actually track in terms of reference/example signals and how they can be used to drive personalization and conversion". The reader should see which signals are read and when, and for each kind of visit, what changes and which step toward an order it aims to help.

## Five character attributes

- **Candid.** It says "would", marks the example as illustrative, and claims no result.
- **In their store.** The reader recognizes their own pages, sections and shoppers before any mechanism.
- **Merchant-held.** The levers read as theirs: the map they approve, the words they approve, the switch they hold.
- **Plainspoken.** Store vocabulary: page, section, visit, shopper, checkout. No architecture terms.
- **Calm.** Nothing blinks, counts down or shouts, which is also what the product promises exploring shoppers.

## Five anti-goals

- **A hype page.** No lift figures, no big-number tiles, no "AI-powered" framing.
- **A SaaS feature grid.** No icon-per-feature cards restating one sentence each.
- **An engineering document.** No decision numbers, statuses, pointers, tables or replay gates.
- **A black box.** Never "the AI decides"; always what is decided ahead of time and by whom.
- **Visual debt.** No box around anything the reader does not act on; one box style where boxes are needed; emphasis only where it is the exception.

## Density target

- **Desktop, first frame at 1280 × 800:** the headline, a one-sentence promise, and the product graphic, with no scrolling.
- **Whole page:** at most five desktop screens and nine phone screens (390 × 844); at most 900 words of body copy.
- **Revised 2026-09-26:** at most seven and a half desktop screens and eleven and a half phone screens. The owner's two requests of that day added a section and the space between sections. The page is navigated from its numbered question list, so length costs less than it did.
- **Revised again for version 3:** at most nine desktop screens and fourteen phone screens. The owner asked a second time for what is tracked and how it drives personalization and conversion, which needs a full reference table and a traced visit. The measured build is 8.6 and 13.7.

## Hierarchy

1. **What it does,** shown on a store page, because the reader must recognize their own store before trusting a mechanism. Then what it tracks, as a reference with example values, and how that becomes a page aimed at an order (added 2026-09-26; two sections from version 3). Together they explain the store page the reader just saw.
2. **What the merchant controls,** because control is the question that decides whether they go further.
3. **How it works,** briefly, because it earns the control claims.
4. **What it will never do,** because it answers the objections a forwarded reader brings.
5. **The first step and the fit,** because that is the only action the page asks for.

## Content and microcopy

- **Say "section", never "zone".** Say "visit" and "shopper"; name the five intent states once, with "hesitating" among them.
- **Name signals in store words:** where the visit came from, never "referrer class", "UTM" or "route template". Quote no cut-off or band, and never say a signal "drives" conversion; say which step it aims to help.
- **Define the freedom map once,** as the one-page map the merchant approves of which sections may change, and how much.
- **Use "would" for everything the system does.** It is being built.
- **Quote no number that can still change.** The audit's gap threshold and the kill-switch delay are described, not quoted.
- **Write no em-dash asides, "not X but Y" framings or colon reveals.** Keep sentences short.

## Motion and feedback

Static by default. A concept may use one interaction that shows the product itself, such as switching the example visit, provided the page is complete and correct before anyone touches it and the interaction respects reduced motion. There is no scroll-driven motion.

## Platform strategy

- **Published as a private page** (a claude.ai artifact): phone width upward, and both themes from one set of tokens.
- **Declined: print and PDF buttons.** The viewer's frame blocks them.
- **Declined: a contact link.** Links such as `mailto:` are unreliable there, and the page names no person.
- **Declined: an embedded video or demo.** The frame cannot embed other sites.

## Surfaces

- `sales/aisles-for-merchants.html` — the merchant page, at desktop (1280 wide) and phone (390 wide), in light and dark

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| The example store page | Aisles (illustration) | Read; in a concept that allows it, switch the example visit | Deciding, comparing, hesitating, exploring; always marked illustrative | Switch back |
| Freedom map | The merchant approves it | Read here; approve in the real service | Fixed, narrow, medium, wide per section; checkout always fixed | Approve a narrower map |
| The switch | The merchant holds it | Read here; flip in the real service | On; off, where every page is today's | Turn back on |
| Approved copy | The merchant approves it | Read here | Approved with a review-by date; expired, which falls back to today's | Re-approve |
| Monthly report | The merchant reads it | Read here | Running estimate marked "not yet decided"; the one fixed-date read | — |
| Intent audit | The merchant asks for it | Ask the sender | Not asked; asked | Decline |

## Prior art, one question per reference

Two questions, both answered from Mobbin section captures on 2026-09-26. These are patterns shipped elsewhere; none of them is evidence that the pattern works for merchants.

1. **How does a page show one page varied for different visitors, legibly?**
   - **[Vercel](https://mobbin.com/sites/sections/e18d84ec-87b6-4467-b2d3-abae6554e867)** puts two copies of one page side by side, each with a visitor marker and real content, such as a greeting and a product. *Adopted:* the example store frames carry real store content, not grey blocks, and each is labeled with the visit it serves.
   - **[User Interviews](https://mobbin.com/sites/sections/1a70b74a-f5f7-4fb8-b73e-8956df5d7ae5)** switches one product capture with tabs, one of which is "Set guardrails". *Adopted in one concept:* a switch between visits over one frame.
   - **[Ploy](https://mobbin.com/sites/sections/9138eef2-4217-4b65-bdac-b9f7909c6d40)** sets "Your website today" against "Your website on Ploy", "with your team approving every change". *Adopted in one concept:* a today-versus-with-Aisles comparison.
2. **How does a page show what the customer stays in control of, without a grid of icon cards?**
   - **[Framer](https://mobbin.com/sites/sections/c809d4ab-d6fb-446e-a6c6-d57e72e5fbda)** shows version history as the real list, with "Live" and "Rollback" marks.
   - **[Grain](https://mobbin.com/sites/sections/68dc4f4e-2d13-4a81-9060-f9195553706f)** shows privacy as the real permission toggles, with names on them.
   - **[incident.io](https://mobbin.com/sites/sections/8b01aa03-9fc7-48bb-9364-f2749faa795d)** and **[OpenAI](https://mobbin.com/sites/sections/9075f113-3b24-4f92-8409-18d24f8bb5a1)** show safety and control as text or icon cards, which is the pattern to avoid.
   - *Adopted:* the merchant's levers appear as the objects they would really touch: the freedom map, a line of approved copy with its review-by date, and the switch.

## Representative states

The pattern's canonical list (§ 2c) is pruned to what a static explainer page has.

- **Kept:** desktop 1280 wide, light and dark. Phone 390 wide, light and dark. The largest text size, at phone width, light.
- **Pruned, and why:**
  - *Active object, upcoming, actionable, dense, empty, failure, changed by source, completed with undo.* The page holds no data, no records and no actions with results.
  - *Increased contrast.* It is not emulated by the capture tool, so the contrast check covers it instead.
