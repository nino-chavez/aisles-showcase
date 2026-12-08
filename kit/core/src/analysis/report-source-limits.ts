/**
 * Limits for the protected report-source reader.  These are deliberately
 * separate from report statistics: exceeding one makes the source unavailable,
 * never a smaller or estimated report.
 */
export interface ReportSourceLimits {
  /** Maximum matching rows from each scanned measurement source. */
  maxRowsPerSource: number;
  /** Maximum UTF-8 JSON bytes for each returned source array. */
  maxEncodedBytesPerSource: number;
  /** Maximum UTF-8 JSON bytes for the complete returned row object. */
  maxTotalEncodedBytes: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  transactionTimeoutMs: number;
}

export const REPORT_SOURCE_LIMIT_MAXIMUMS = {
  rowsPerSource: 100_000,
  encodedBytesPerSource: 8 * 1024 * 1024,
  totalEncodedBytes: 16 * 1024 * 1024,
  statementTimeoutMs: 60_000,
  lockTimeoutMs: 60_000,
  transactionTimeoutMs: 120_000,
} as const;

export class ReportSourceUnavailableError extends Error {
  override readonly name = 'ReportSourceUnavailableError';

  constructor(readonly reason: 'invalid_arguments' | 'invalid_limits' | 'store_not_found' | 'row_ceiling_exceeded' | 'encoded_byte_ceiling_exceeded') {
    super(`report source unavailable: ${reason}`);
  }
}

function positiveInteger(value: number, maximum: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value) && value > 0 && value <= maximum;
}

export function assertReportSourceLimits(limits: ReportSourceLimits): void {
  if (!positiveInteger(limits.maxRowsPerSource, REPORT_SOURCE_LIMIT_MAXIMUMS.rowsPerSource)
    || !positiveInteger(limits.maxEncodedBytesPerSource, REPORT_SOURCE_LIMIT_MAXIMUMS.encodedBytesPerSource)
    || !positiveInteger(limits.maxTotalEncodedBytes, REPORT_SOURCE_LIMIT_MAXIMUMS.totalEncodedBytes)
    || !positiveInteger(limits.statementTimeoutMs, REPORT_SOURCE_LIMIT_MAXIMUMS.statementTimeoutMs)
    || !positiveInteger(limits.lockTimeoutMs, REPORT_SOURCE_LIMIT_MAXIMUMS.lockTimeoutMs)
    || !positiveInteger(limits.transactionTimeoutMs, REPORT_SOURCE_LIMIT_MAXIMUMS.transactionTimeoutMs)
    || limits.transactionTimeoutMs < limits.statementTimeoutMs
  ) throw new ReportSourceUnavailableError('invalid_limits');
}
