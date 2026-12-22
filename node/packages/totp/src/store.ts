/** A user's TOTP: the secret as protected data, and whether the enrollment was confirmed. */
export interface TotpCredential {
  userId: string
  /** The Base32 secret, encrypted with the context `tars.totp.{userId}`. */
  protectedSecret: string
  /** When the enrollment was confirmed; undefined while pending. */
  confirmedAt?: Date
  /** The step of the last accepted code; undefined before the first. */
  lastUsedStep?: number
}

/** Where the application keeps its users' TOTP secrets and recovery codes. */
export interface TotpCredentialStore {
  find(userId: string): Promise<TotpCredential | undefined>
  /** Inserts or replaces the user's credential. */
  save(credential: TotpCredential): Promise<void>
  /** Removes the user's credential and recovery codes. */
  delete(userId: string): Promise<void>
  /**
   * Records `step` as the last used step only when it is greater than the one recorded, in one atomic operation
   * (`UPDATE ... WHERE last_used_step IS NULL OR last_used_step < $step`); false when it is not, so a replay fails.
   */
  tryRecordStep(userId: string, step: number): Promise<boolean>
  /** Replaces the user's recovery codes with these hashes. */
  replaceRecoveryCodes(userId: string, hashes: string[]): Promise<void>
  /** Marks an unused recovery code as used, atomically; false when there is none with this hash. */
  tryConsumeRecoveryCode(userId: string, hash: string, usedAt: Date): Promise<boolean>
}
