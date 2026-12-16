export interface Hasher {
  /** Lower-case hex SHA-256 of the UTF-8 string. */
  sha256Hex(input: string): string;
}
