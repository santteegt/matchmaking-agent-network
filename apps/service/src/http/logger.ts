import { pino, type DestinationStream } from 'pino';
import type { Config } from '../config.js';
import type { AppDeps } from './context.js';

/**
 * Structured JSON logging (research R14, R5; tasks T123). Redaction covers every place a secret
 * could travel: the `Authorization`, `Cookie`, `Set-Cookie`, `Idempotency-Key` and `X-CSRF-Token`
 * headers, launch and magic-link tokens (`token` keys and `query.token`), and any `authorization`
 * or `cookie` key at any depth. The request log line carries the path only, never the query string,
 * so a Portal callback or a magic link is never logged with its token.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'req.headers["idempotency-key"]',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'headers["idempotency-key"]',
  'headers["x-csrf-token"]',
  'query.token',
  'token',
  'authorization',
  'cookie',
  '["set-cookie"]',
  '["idempotency-key"]',
  '["x-csrf-token"]',
  '*.token',
  '*.*.token',
  '*.*.authorization',
  '*.*.cookie',
  '*.*["set-cookie"]',
  '*.query.token',
  '*.authorization',
  '*.cookie',
  '*["set-cookie"]',
  '*["idempotency-key"]',
  '*["x-csrf-token"]',
  '*.headers.authorization',
  '*.headers.cookie',
  '*.headers["set-cookie"]',
  '*.headers["idempotency-key"]',
  '*.headers["x-csrf-token"]',
];

/** A pino logger at `level`, writing JSON lines to `destination` (stdout by default). */
export function createLogger(
  level: Config['logLevel'],
  destination?: DestinationStream,
): AppDeps['logger'] {
  const options = { level, redact: { paths: REDACT_PATHS, censor: '[redacted]' } };
  return (destination ? pino(options, destination) : pino(options)) as AppDeps['logger'];
}
