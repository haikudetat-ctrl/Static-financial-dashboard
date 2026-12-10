/** The part of a Supabase count query result these helpers read. */
export type CountResult = {
  count: number | null;
  error: { message: string } | null;
};

/**
 * The exact count from a `select(..., { count: "exact" })` query.
 *
 * A failed query also comes back with a null count, so reading `count ?? 0`
 * turns "the query is broken" into "nothing is waiting". This throws instead.
 */
export function exactCount(result: CountResult, what: string): number {
  if (result.error) {
    throw new Error(`Couldn't count ${what}: ${result.error.message}`);
  }
  return result.count ?? 0;
}
