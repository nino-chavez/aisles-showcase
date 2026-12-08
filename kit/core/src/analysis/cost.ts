export interface CostUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface CostLanding {
  landing: { outcome: 'ok' | 'timeout' | 'error' | 'budget_refused'; usage?: CostUsage };
}

export interface CostReclassification {
  usage?: CostUsage;
}

export interface Cost {
  notCausal: true;
  calls: { landings: number; reclassifications: number; total: number; refusedByCap: number };
  tokens: { input: number; output: number; total: number };
  perThousandVisitors: { calls: number; inputTokens: number; outputTokens: number; totalTokens: number };
}

function sumUsage(rows: readonly { usage?: CostUsage }[]): Cost['tokens'] {
  let input = 0;
  let output = 0;
  for (const row of rows) {
    input += row.usage?.inputTokens ?? 0;
    output += row.usage?.outputTokens ?? 0;
  }
  return { input, output, total: input + output };
}

/** Computes recorded model use. Missing provider usage stays zero rather than becoming an estimated spend. */
export function computeCost(input: {
  landings: readonly CostLanding[];
  reclassifications: readonly CostReclassification[];
  visitors: number;
}): Cost {
  const landingUsage = input.landings.map((landing) => landing.landing);
  const landingTokens = sumUsage(landingUsage);
  const reclassificationTokens = sumUsage(input.reclassifications);
  const tokens = {
    input: landingTokens.input + reclassificationTokens.input,
    output: landingTokens.output + reclassificationTokens.output,
    total: landingTokens.total + reclassificationTokens.total,
  };
  const totalCalls = input.landings.length + input.reclassifications.length;
  const perThousand = (value: number) => input.visitors === 0 ? 0 : value * 1_000 / input.visitors;
  return {
    notCausal: true,
    calls: {
      landings: input.landings.length,
      reclassifications: input.reclassifications.length,
      total: totalCalls,
      refusedByCap: input.landings.filter((landing) => landing.landing.outcome === 'budget_refused').length,
    },
    tokens,
    perThousandVisitors: {
      calls: perThousand(totalCalls),
      inputTokens: perThousand(tokens.input),
      outputTokens: perThousand(tokens.output),
      totalTokens: perThousand(tokens.total),
    },
  };
}
