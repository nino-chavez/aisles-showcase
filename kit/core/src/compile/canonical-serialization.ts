/**
 * Stable JSON serialization used for immutable table hashes. This module stays
 * runtime-neutral so read-only browser and Worker consumers can verify bytes
 * without importing the compiler's Node hash implementation.
 */
export function canonicalSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalSerialize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalSerialize(record[key])}`)
    .join(',')}}`;
}
