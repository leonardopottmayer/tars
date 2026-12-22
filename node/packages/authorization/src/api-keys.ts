/** Claims of a user authenticated with an API key, besides its owner's `sub` (the same names as .NET). */
export const ApiKeyClaims = {
  /** The key's id: its presence tells a key from a session. */
  KeyId: 'api_key_id',
  /** `full` (the key does what its owner does) or `listed`. */
  Access: 'api_key_access',
  /** The permissions a `listed` key lists, as an array. */
  Permission: 'api_key_permission',
} as const
