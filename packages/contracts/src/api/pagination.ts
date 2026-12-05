/**
 * Pagination contracts. See docs/API-CONTRACTS.md §4.
 * [page] for management tables, [cursor] for append-only streams.
 */
export const PAGE_SIZE_DEFAULT = 20;
export const PAGE_SIZE_MAX = 100;
export const CURSOR_LIMIT_DEFAULT = 50;
export const CURSOR_LIMIT_MAX = 100;

export interface PagePaginationQuery {
  page?: number; // >= 1, default 1
  pageSize?: number; // 1..100, default 20
  sort?: string; // "field" | "-field", allow-listed per endpoint
}

export interface CursorPaginationQuery {
  limit?: number; // 1..100, default 50
  cursor?: string; // opaque base64url of { createdAt, id }
}

export interface PagePagination {
  type: 'page';
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface CursorPagination {
  type: 'cursor';
  limit: number;
  nextCursor: string | null;
}
