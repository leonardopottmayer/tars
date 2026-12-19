import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { applyPatch, groupJson, parseFilter, SCHEMAS, ScimError, toGroup, toUser, userJson } from '../src/index.js'

type Case = Record<string, any>
const v = vectors<Record<string, any>>('scim')
const NOW = new Date('2026-12-19T12:00:00Z')

describe('spec/conformance/scim.json', () => {
  it.each(v.filters as Case[])('parses $filter', (c) => expect(parseFilter(c.filter)).toEqual(c.tree))

  it.each(v.invalidFilters as Case[])('refuses $reason', (c) => {
    expect(() => parseFilter(c.filter)).toThrow(expect.objectContaining({ status: 400, scimType: 'invalidFilter' }))
  })

  it.each(v.patches as Case[])('patch: $reason', (c) => {
    const request = { schemas: [SCHEMAS.patchOp], Operations: c.operations }
    const run = () => {
      if (c.resource === 'user') {
        const json = userJson(toUser(v.user, 'u1', NOW, NOW))
        return userJson(toUser(applyPatch(json, request, 'user'), 'u1', NOW, NOW))
      }
      return groupJson(toGroup(applyPatch(groupJson(toGroup(v.group, 'g1', NOW, NOW)), request, 'group'), 'g1', NOW, NOW))
    }
    if (c.status) {
      let error: unknown
      try {
        run()
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(ScimError)
      expect(error).toMatchObject({ status: Number(c.status), scimType: c.scimType ?? undefined })
      return
    }
    const { meta: _, ...result } = run()
    expect(result).toEqual(c.result)
  })
})
