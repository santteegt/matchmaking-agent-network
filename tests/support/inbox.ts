import type { Client } from './actors.js';
import type { Json } from './json.js';

/**
 * Pages `GET /v1/inbox` from `after` until `has_more` is false and returns every event once, in
 * the order the service delivered them. Throws with the response body on a non-200.
 */
export async function readAll(
  client: Client,
  opts: { after?: number; limit?: number } = {},
): Promise<Json[]> {
  const events: Json[] = [];
  let after = opts.after ?? 0;
  for (let page = 0; page < 1000; page += 1) {
    const limit = opts.limit ? `&limit=${opts.limit}` : '';
    const res = await client.get(`/v1/inbox?after=${after}${limit}`);
    if (res.status !== 200) {
      throw new Error(
        `GET /v1/inbox?after=${after} answered ${res.status}: ${res.text.slice(0, 300)}`,
      );
    }
    events.push(...res.data.events);
    after = res.data.next_after;
    if (!res.data.has_more) return events;
  }
  throw new Error('GET /v1/inbox never reported has_more=false');
}

/** Events of one kind (optionally for one negotiation) from a list returned by `readAll`. */
export function ofKind(events: Json[], kind: string, negotiationId?: string): Json[] {
  return events.filter(
    (e) => e.kind === kind && (negotiationId === undefined || e.negotiation_id === negotiationId),
  );
}
