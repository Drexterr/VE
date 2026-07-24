/**
 * node-postgres only JSON.stringify()s plain objects passed as query params — a JS *array*
 * passed directly gets serialized as a Postgres array literal instead (its default behavior for
 * `Array.isArray(val)`), which silently corrupts any array-shaped value written to a jsonb
 * column (found via live testing: a transcript array crashed the insert with "invalid input
 * syntax for type json"). Always pass jsonb params through this instead of raw.
 */
export function toJsonb(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}
