// Pagination helpers — pure, no I/O of their own.
//
// fetchAllPages: drains a Supabase-style paged query completely so lists are
// never silently truncated at the PostgREST default row cap (1000).
// paginateArray: client-side slicing for display (page controls over an
// already-fetched array).

export type PageResult<T> = {
  data: T[] | null;
  error: unknown;
};

export type FetchPage<T> = (offset: number, limit: number) => Promise<PageResult<T>>;

/** Default page size: matches the PostgREST default cap. */
export const DEFAULT_PAGE_SIZE = 1000;

/**
 * Hard ceiling on the number of pages fetched in one call. Guards against an
 * infinite loop when a backend ignores offset/limit and always returns a full
 * page. 10_000 pages x 1000 rows = 10M rows — far beyond any real table here;
 * hitting it means something is wrong, so we throw instead of looping forever.
 */
export const MAX_PAGES = 10_000;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return String(error);
}

/**
 * Fetch every row through `fetchPage(offset, limit)` until a short page
 * (fewer rows than `pageSize`, including an empty page) is returned.
 *
 * - Throws (does not return partial data) as soon as any page reports an
 *   error, so callers never mistake a truncated list for the full one.
 * - Throws if `pageSize` is not a positive integer.
 * - Throws after MAX_PAGES full pages (infinite-loop protection).
 * - A page returning MORE rows than requested is accepted as-is; the next
 *   offset advances by the number of rows actually received.
 * - `data: null` with no error is treated as an empty (final) page.
 */
export async function fetchAllPages<T>(
  fetchPage: FetchPage<T>,
  pageSize: number = DEFAULT_PAGE_SIZE,
): Promise<T[]> {
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new Error(`fetchAllPages: pageSize must be a positive integer, got ${pageSize}`);
  }
  const all: T[] = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await fetchPage(offset, pageSize);
    if (error) {
      throw new Error(`fetchAllPages: page at offset ${offset} failed: ${errorMessage(error)}`);
    }
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) return all;
    offset += rows.length;
  }
  throw new Error(
    `fetchAllPages: exceeded ${MAX_PAGES} pages of ${pageSize} rows — aborting (possible infinite loop)`,
  );
}

export type Paginated<T> = {
  /** Rows of the (clamped) current page. */
  items: T[];
  /** Current page, 1-based, clamped into [1, totalPages]. */
  page: number;
  pageSize: number;
  totalItems: number;
  /** Always >= 1, even for an empty array. */
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  /** 0-based index of the first item of this page within the full array. */
  startIndex: number;
  /** 0-based index one past the last item of this page. */
  endIndex: number;
};

/**
 * Slice `items` for display. `page` is 1-based and clamped: asking for a page
 * past the end returns the last page (so deleting the last row of a page does
 * not leave the UI on an empty page), asking below 1 returns the first.
 * A non-positive / non-integer pageSize falls back to DEFAULT_PAGE_SIZE…
 * except that display page sizes are small, so invalid input uses 20.
 */
export function paginateArray<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): Paginated<T> {
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 20;
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const wanted = Number.isFinite(page) ? Math.trunc(page) : 1;
  const current = Math.min(Math.max(1, wanted), totalPages);
  const startIndex = (current - 1) * size;
  const endIndex = Math.min(startIndex + size, totalItems);
  return {
    items: items.slice(startIndex, endIndex),
    page: current,
    pageSize: size,
    totalItems,
    totalPages,
    hasPrev: current > 1,
    hasNext: current < totalPages,
    startIndex,
    endIndex,
  };
}
