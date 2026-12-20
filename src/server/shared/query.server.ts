export interface PagedQueryResult<T> {
  data: T[];
  error: { message: string } | null;
  truncated: boolean;
}

type RangeableQuery<T> = {
  range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
};

/**
 * Fetches all rows from a PostgREST query in explicit pages so tables larger than
 * the default 1,000-row API cap are not silently truncated.
 */
export async function fetchAllRowsPaged<T>(
  buildQuery: () => RangeableQuery<T>,
  options: { pageSize?: number; maxRows?: number } = {},
): Promise<PagedQueryResult<T>> {
  const pageSize = Math.max(1, Math.min(options.pageSize ?? 1000, 1000));
  const maxRows = Math.max(pageSize, options.maxRows ?? 10_000);
  const rows: T[] = [];
  let from = 0;

  while (from < maxRows) {
    const batchLimit = Math.min(pageSize, maxRows - from);
    const to = from + batchLimit - 1;
    const { data, error } = await buildQuery().range(from, to);
    if (error) {
      return { data: [], error, truncated: false };
    }
    const page = data ?? [];
    rows.push(...page);
    if (page.length < batchLimit) {
      return { data: rows, error: null, truncated: false };
    }
    from += page.length;
  }

  return { data: rows, error: null, truncated: true };
}
