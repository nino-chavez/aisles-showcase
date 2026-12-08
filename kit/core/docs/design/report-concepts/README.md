# Reports concepts

Three static owner-choice studies for the Aisles console Reports screen. They use a fixed seed for fictional Kibble & Co. rows. `build-concepts.ts` calls the real `computeRead` for every Value figure. Delivery, Cost and Trust figures are generated and labeled as such. These files are design studies, not the console implementation.

## Concept A — Answer sheet

Answer sheet is a single reading path: the status sentence, the interval against zero, the denominators and checks that support it, then the secondary Value measures and the other reporting views. It gives up rapid historical comparison in return for the clearest forwarded-report shape.

## Concept B — Timeline

Timeline makes report history the primary object. Its rail selects a report, while the main panel shows the running estimates approaching the horizon before revealing the selected report’s evidence. It gives up the compact single-report page and needs the reader to understand time before detail.

## Concept C — Briefing

Briefing is a review-call memo. It puts what is known, unknown, and decision-changing on the left, with the exact evidence for those sentences on the right. It gives up scanning many report dates at once in exchange for a presenter-led conversation.

## Generate and check

Run the generator with `npx tsx docs/design/report-concepts/build-concepts.ts`, then run `node docs/design/report-concepts/check-generated.mjs`.

Generated output:

- `data/reports.json`
- One `concept-{a,b,c}-{state}.html` file for each of the ten representative states
