import type { Db } from '@mm/db';

/** The SC-005 close-out figures. */
export interface UnreadEventsCheck {
  /** The instant applied as ISO 8601 UTC, or null for all time. */
  since: string | null;
  checked_at: string;
  events_total: number;
  events_acknowledged: number;
  /** Unacknowledged although an agent credential of the member checked in after the event. */
  unread_past_checkin: number;
  /** Unacknowledged; the member has agent credentials, none checked in after the event. */
  unread_agent_not_back_yet: number;
  /** Unacknowledged; the member has no agent credential (web only, informational). */
  unread_web_only: number;
  members_with_unread_past_checkin: Array<{ handle: string; count: number; kinds: string[] }>;
  sc_005_met: boolean;
}

interface UnreadRow {
  handle: string | null;
  kind: string;
  has_agent: number;
  past_checkin: number;
}

/**
 * SC-005: "no event created for an offline participant is lost; every event is read by its
 * participant within one check-in after it comes back". Only each credential's latest check-in is
 * stored, so the check is: events with no `received_at` whose member has an agent credential with
 * `last_checkin_at` later than the event's creation (any agent credential counts, revoked or not: a
 * recorded check-in is a fact). A read: it issues SELECT statements only, so a read-only handle works.
 * `sinceMs` limits the events to those created at or after it.
 */
export function checkUnreadEvents(
  db: Db,
  sinceMs: number | null,
  nowMs: number,
): UnreadEventsCheck {
  const from = sinceMs ?? -1;
  const client = db.$client;
  const totals = client
    .prepare(
      `SELECT count(*) AS total, count(received_at) AS acknowledged
         FROM inbox_events WHERE created_at >= ?`,
    )
    .get(from) as { total: number; acknowledged: number };
  const unread = client
    .prepare(
      `SELECT m.handle AS handle, e.kind AS kind,
              EXISTS (SELECT 1 FROM credentials c
                       WHERE c.member_id = e.member_id AND c.kind = 'agent') AS has_agent,
              EXISTS (SELECT 1 FROM credentials c
                       WHERE c.member_id = e.member_id AND c.kind = 'agent'
                         AND c.last_checkin_at IS NOT NULL
                         AND c.last_checkin_at > e.created_at) AS past_checkin
         FROM inbox_events e JOIN members m ON m.id = e.member_id
        WHERE e.received_at IS NULL AND e.created_at >= ?`,
    )
    .all(from) as UnreadRow[];

  let pastCheckin = 0;
  let notBack = 0;
  let webOnly = 0;
  const byMember = new Map<string, { count: number; kinds: Set<string> }>();
  for (const row of unread) {
    if (!row.has_agent) webOnly += 1;
    else if (!row.past_checkin) notBack += 1;
    else {
      pastCheckin += 1;
      const key = row.handle ?? '(no handle)';
      const entry = byMember.get(key) ?? { count: 0, kinds: new Set<string>() };
      entry.count += 1;
      entry.kinds.add(row.kind);
      byMember.set(key, entry);
    }
  }
  return {
    since: sinceMs === null ? null : new Date(sinceMs).toISOString(),
    checked_at: new Date(nowMs).toISOString(),
    events_total: totals.total,
    events_acknowledged: totals.acknowledged,
    unread_past_checkin: pastCheckin,
    unread_agent_not_back_yet: notBack,
    unread_web_only: webOnly,
    members_with_unread_past_checkin: [...byMember.entries()]
      .map(([handle, v]) => ({ handle, count: v.count, kinds: [...v.kinds].sort() }))
      .sort((a, b) => b.count - a.count || a.handle.localeCompare(b.handle)),
    sc_005_met: pastCheckin === 0,
  };
}
