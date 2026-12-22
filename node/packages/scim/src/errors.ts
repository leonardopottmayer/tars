/** A SCIM error (RFC 7644, section 3.12): answered as the SCIM error body, not Problem Details. */
export class ScimError extends Error {
  override name = 'ScimError'
  /** `scimType`; none on a 404. */
  constructor(
    readonly status: number,
    readonly scimType: string | undefined,
    detail: string,
  ) {
    super(detail)
  }
}
