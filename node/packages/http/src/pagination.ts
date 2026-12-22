export interface PaginationInfo {
  page: number
  pageSize: number
  totalCount: number
}

/**
 * The pagination headers of a list response (spec/http-responses.md). Browsers only show them to scripts listed in
 * `Access-Control-Expose-Headers`.
 */
export const paginationHeaders = ({ page, pageSize, totalCount }: PaginationInfo): Record<string, string> => ({
  'X-Pagination-Page': String(page),
  'X-Pagination-PageSize': String(pageSize),
  'X-Pagination-TotalCount': String(totalCount),
  'X-Pagination-TotalPages': String(pageSize > 0 ? Math.ceil(totalCount / pageSize) : 0),
})
