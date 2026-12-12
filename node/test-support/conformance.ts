import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Reads a vector file from `spec/conformance/`, the cases every Tars implementation must pass. */
export const vectors = <T>(name: string): T =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../spec/conformance', `${name}.json`), 'utf8')) as T
