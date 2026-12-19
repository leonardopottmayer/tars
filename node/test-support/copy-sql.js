// The DDL lives once in spec/sql, shared with .NET. Each package ships its own tables under sql/ (gitignored),
// copied here on every install: locally, in CI and before the release packs.
import { cpSync, readdirSync } from 'node:fs'

const spec = new URL('../../spec/sql/', import.meta.url)
const packages = { 'data-sql': ['outbox', 'inbox'], 'webhooks-sql': ['webhooks'], 'identity-provider-oidc-provider': ['identity-provider'] }

for (const [name, tables] of Object.entries(packages))
  for (const file of readdirSync(spec))
    if (tables.includes(file.split('.')[0])) cpSync(new URL(file, spec), new URL(`../packages/${name}/sql/${file}`, import.meta.url))
