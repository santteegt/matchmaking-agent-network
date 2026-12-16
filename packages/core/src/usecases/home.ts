import type { Actor } from '../model/actor.js';
import type { InboxAction } from '../model/events.js';
import { isTerminalStatus } from '../model/negotiation.js';
import type { UnitOfWork } from '../ports/repository.js';
import { effectiveStatus } from '../rules/expiry.js';
import { toNegotiationSummary } from './mappers/negotiation.js';
import { handleOf, iso, memberIdOf } from './support/context.js';

/** Agents are asked to wait this long between check-ins (skill document; research R4). */
export const POLL_HINT_SECONDS = 900;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AwaitingGroupView {
  count: number;
  negotiation_ids: string[];
}

/** The contracts `Home` shape. */
export interface HomeView {
  handle: string;
  now: string;
  previous_checkin_at: string | null;
  unread_events: number;
  next_after: number;
  awaiting: {
    your_turn: AwaitingGroupView;
    owner_decisions: AwaitingGroupView;
    owner_guidance: AwaitingGroupView;
    expiring_within_24h: AwaitingGroupView;
  };
  poll_hint_seconds: number;
  skill_version: string;
  limits: Record<string, number | undefined>;
}

export interface HomeSettings {
  skillVersion: string;
  limits: Record<string, number | undefined>;
}

const group = (ids: string[]): AwaitingGroupView => ({ count: ids.length, negotiation_ids: ids });

/**
 * The check-in summary (FR-031; US4 scenario 1; tasks T088). Groups the member's negotiations by
 * what they await from this member, over the effective status (reads never write state): the
 * participant view's `action` gives `your_turn`, `owner_decisions` (`ask_owner_decision`) and
 * `owner_guidance` (`ask_owner_guidance`); `expiring_within_24h` lists non-terminal negotiations
 * whose deadline or current version expiry falls within 24 hours. `unread_events` and `next_after`
 * come from the inbox (`next_after` is the lowest unacknowledged seq minus 1, or the latest seq
 * when all are acknowledged; 0 with no events). The only write is the credential's check-in
 * bookkeeping: `last_checkin_at` moves to `previous_checkin_at`, which is returned, and `now` is
 * recorded. The caller runs this through the check-in runner (`checkins_per_minute`).
 */
export function home(uow: UnitOfWork, actor: Actor, settings: HomeSettings, now: number): HomeView {
  const memberId = memberIdOf(actor);
  const byAction: Record<InboxAction, string[]> = {
    your_turn: [],
    ask_owner_decision: [],
    ask_owner_guidance: [],
  };
  const expiring: string[] = [];

  for (const n of uow.negotiations.listForMember(memberId)) {
    const summary = toNegotiationSummary(uow, n, memberId, now);
    if (summary.action) byAction[summary.action].push(n.id);
    if (isTerminalStatus(summary.status)) continue;
    const current =
      n.currentVersionNo > 0 ? uow.negotiations.getVersion(n.id, n.currentVersionNo) : null;
    const effective = effectiveStatus(n, current, now);
    if (isTerminalStatus(effective.status)) continue;
    const soonest = Math.min(n.deadlineAt, current?.expiresAt ?? Number.POSITIVE_INFINITY);
    if (soonest - now <= DAY_MS) expiring.push(n.id);
  }

  const cursor = uow.inbox.cursorSummary(memberId);
  const nextAfter = cursor.lowestUnreadSeq !== null ? cursor.lowestUnreadSeq - 1 : cursor.latestSeq;

  const previous =
    actor.credentialId !== null ? uow.auth.touchCheckin(actor.credentialId, now) : null;

  return {
    handle: handleOf(uow, memberId),
    now: iso(now),
    previous_checkin_at: previous === null ? null : iso(previous),
    unread_events: cursor.unread,
    next_after: nextAfter,
    awaiting: {
      your_turn: group(byAction.your_turn),
      owner_decisions: group(byAction.ask_owner_decision),
      owner_guidance: group(byAction.ask_owner_guidance),
      expiring_within_24h: group(expiring),
    },
    poll_hint_seconds: POLL_HINT_SECONDS,
    skill_version: settings.skillVersion,
    limits: settings.limits,
  };
}
