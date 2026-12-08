# Reference values for the rule-baseline evaluator

These fixtures were generated on 2026-09-27 by the owner's session, outside this repository's code, so the evaluator is tested against an independent implementation. Every input is synthetic. Do not edit an expected value to make a test pass: a mismatch is a finding.

| File | What it checks | Reference |
|---|---|---|
| `rule_baseline.json` | `RuleBaseline` evaluation, `04-contracts.md` lines 155-170: score = log prior plus the weights of every rule that fires; probabilities are the softmax of score over temperature across the non-'unclear' states; certainty is 1 − H(p)/ln(k); the state is the most probable one, or 'unclear' when certainty is below `unclearBelow` | `scipy.special.softmax`, `scipy.stats.entropy` (natural log) |

The generator's choices where 04 is silent are stated in the file's `rule` field: a signal missing from the input is absent; `eq` compares with `values[0]` and `in` with any of `values`; a rule's weight on 'unclear' is ignored; ties are excluded.
