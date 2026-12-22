import type { SqlDatabase } from '@leonardopottmayer/tars-data-sql'
import type { Adapter } from 'oidc-provider'
import { CONSENT_MODEL, type TarsAdapter } from './index.js'
import { sqlArtifacts } from './sql-adapter/artifacts.js'
import { sqlClients } from './sql-adapter/clients.js'
import { sqlConsents } from './sql-adapter/consents.js'
import { sqlRunner } from './sql-adapter/runner.js'

export interface SqlAdapterOptions {
  /** The tables, with their schema when it isn't the connection's default. */
  clientTable?: string
  consentTable?: string
  artifactTable?: string
  now?: () => number
}

/**
 * panva's adapter on the tables of Tars for .NET's identity provider (`sql/identity-provider.*.sql`, the same as
 * Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore's): registered clients in `tars_idp_client`, consents in
 * `tars_idp_consent`, and everything else panva keeps (sessions, interactions, grants, codes, tokens) in
 * `tars_idp_artifact`, with panva's JSON in `payload`. A code or a token is read only by the engine that wrote it.
 */
export function sqlAdapter<Tx>(database: SqlDatabase<Tx>, options: SqlAdapterOptions = {}) {
  const { clientTable = 'tars_idp_client', consentTable = 'tars_idp_consent', artifactTable = 'tars_idp_artifact', now = Date.now } = options
  const runner = sqlRunner(database, now)
  const artifacts = sqlArtifacts(runner, artifactTable, now)
  const clients = sqlClients(runner, clientTable)
  const consents = sqlConsents(runner, consentTable)

  const none = async () => undefined

  return class SqlAdapter implements TarsAdapter {
    readonly name: string
    readonly upsert: Adapter['upsert']
    readonly find: Adapter['find']
    readonly findByUid: Adapter['findByUid']
    readonly findByUserCode: Adapter['findByUserCode']
    readonly consume: Adapter['consume']
    readonly destroy: Adapter['destroy']
    readonly revokeByGrantId: Adapter['revokeByGrantId']
    readonly revokeByAccountAndClient: TarsAdapter['revokeByAccountAndClient']
    readonly insertOnce: TarsAdapter['insertOnce']
    readonly existsFor: TarsAdapter['existsFor']
    readonly prune: TarsAdapter['prune']

    constructor(name: string) {
      this.name = name
      const target = name === 'Client' ? clients : name === CONSENT_MODEL ? consents : artifacts(name)
      const artifact = artifacts(name)

      this.upsert = (id, payload, expiresIn) => target.upsert(id, payload, expiresIn)
      this.find = (id) => target.find(id)
      this.destroy = (id) => target.destroy(id)
      this.findByUid = 'findByUid' in target ? target.findByUid : none
      this.findByUserCode = 'findByUserCode' in target ? target.findByUserCode : none
      this.consume = 'consume' in target ? target.consume : none
      this.revokeByGrantId = artifact.revokeByGrantId
      this.revokeByAccountAndClient = artifact.revokeByAccountAndClient
      this.insertOnce = artifact.insertOnce
      this.existsFor = artifact.existsFor
      this.prune = artifact.prune
    }
  }
}
