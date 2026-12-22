import { PROBLEM_CONTENT_TYPE, problemForStatus } from '@leonardopottmayer/tars-core'

/** The 401 answer to a refused token: Problem Details with `WWW-Authenticate: Bearer error="invalid_token"`. */
export const invalidTokenAnswer = (path: string | undefined) => ({
  status: 401,
  headers: { 'content-type': PROBLEM_CONTENT_TYPE, 'www-authenticate': 'Bearer error="invalid_token"' },
  body: JSON.stringify(problemForStatus(401, { instance: path })),
})
