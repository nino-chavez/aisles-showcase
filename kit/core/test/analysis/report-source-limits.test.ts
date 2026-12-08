import { expect, it } from 'vitest';

import { assertReportSourceLimits, REPORT_SOURCE_LIMIT_MAXIMUMS, ReportSourceUnavailableError } from '../../src/analysis/report-source-limits.js';

const valid = {
  maxRowsPerSource: 10,
  maxEncodedBytesPerSource: 1_024,
  maxTotalEncodedBytes: 2_048,
  statementTimeoutMs: 100,
  lockTimeoutMs: 100,
  transactionTimeoutMs: 200,
};

it('accepts finite positive report-source ceilings', () => {
  expect(() => assertReportSourceLimits(valid)).not.toThrow();
});

it.each([
  { ...valid, maxRowsPerSource: 0 },
  { ...valid, maxEncodedBytesPerSource: Number.POSITIVE_INFINITY },
  { ...valid, maxTotalEncodedBytes: 1.5 },
  { ...valid, statementTimeoutMs: REPORT_SOURCE_LIMIT_MAXIMUMS.statementTimeoutMs + 1 },
  { ...valid, transactionTimeoutMs: 99 },
])('rejects an invalid ceiling without loading rows', (limits) => {
  expect(() => assertReportSourceLimits(limits)).toThrow(ReportSourceUnavailableError);
  expect(() => assertReportSourceLimits(limits)).toThrow('invalid_limits');
});
