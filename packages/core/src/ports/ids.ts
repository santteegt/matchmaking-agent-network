export interface IdGenerator {
  /** A new ULID (sortable, no global counter exposed). */
  ulid(): string;
  /** `bytes` random bytes encoded base64url (no padding). */
  randomToken(bytes: number): string;
}
