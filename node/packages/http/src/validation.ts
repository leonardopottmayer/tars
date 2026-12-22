import { pointerFor, validationError } from '@leonardopottmayer/tars-core'
import type { StandardSchemaV1 } from '@standard-schema/spec'

/**
 * Validates `value` with any Standard Schema library (Zod, Valibot, ArkType...) and returns the parsed value, or throws
 * a validation `TarsError` whose field errors point at each invalid field (`#/items/0/quantity`), answered as a 400.
 */
export async function parse<S extends StandardSchemaV1>(schema: S, value: unknown): Promise<StandardSchemaV1.InferOutput<S>> {
  const result = await schema['~standard'].validate(value)
  if (!result.issues) return result.value

  throw validationError(
    result.issues.map((issue) => ({
      pointer: pointerFor((issue.path ?? []).map((s) => (typeof s === 'object' ? s.key : s))),
      detail: issue.message,
    })),
  )
}
