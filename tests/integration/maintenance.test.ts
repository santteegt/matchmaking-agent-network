import { runMaintenance, type MaintenanceCounts } from '@mm/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY, HOUR, MINUTE } from '../support/clock.js';
import {
  approveOk,
  createListing,
  expectStatus,
  getNegotiation,
  listingBody,
  openNegotiation,
  reachDeal,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { issueInvite, join } from '../support/identity.js';
import { ofKind, readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';
import { launchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';

/**
 * The maintenance job (T117): FR-022, FR-024, FR-042; research R13; transitions T15 and T16.
 * `runMaintenance` is called directly with the fake clock, so no timer is involved. Tag: [polish].
 */

let t: TestApp;
let seller: Client;
let buyer: Client;
let root: Client;

beforeEach(async () => {
  t = await createTestApp({
    config: { STALLED_AFTER_HOURS: 1, ADMIN_PORTAL_SUBJECTS: 'user:77' },
  });
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
  root = admin(t, { handle: 'overseer' });
});

afterEach(async () => {
  await t.close();
});

const run = (): MaintenanceCounts =>
  runMaintenance(
    t.repository.transactions,
    { clock: t.clock, ids: t.ids, hasher: t.hasher },
    { stalledAfterHours: t.config.negotiation.stalledAfterHours },
    t.clock.now(),
  );

const newListing = (over: Json = {}): Promise<Json> =>
  createListing(seller, { availability: null, ...over });
const auditOf = (action: string, nid?: string): Json[] =>
  t.rows(
    `SELECT * FROM audit_entries WHERE action = ?${nid ? ' AND negotiation_id = ?' : ''} ORDER BY at, id`,
    ...(nid ? [action, nid] : [action]),
  );
const row = (nid: string): Json => t.row('SELECT * FROM negotiations WHERE id = ?', nid) as Json;
const soon = (ms: number): string => new Date(t.clock.now() + ms).toISOString();

describe('[polish] runMaintenance on nothing (T117, FR-042)', () => {
  it('returns every count as zero on an empty database, one immediate transaction per step', async () => {
    let transactions = 0;
    const counting = {
      immediate: <R>(fn: Parameters<typeof t.repository.transactions.immediate<R>>[0]): R => {
        transactions += 1;
        return t.repository.transactions.immediate(fn);
      },
      read: t.repository.transactions.read,
    } as typeof t.repository.transactions;
    const counts = runMaintenance(
      counting,
      { clock: t.clock, ids: t.ids, hasher: t.hasher },
      { stalledAfterHours: t.config.negotiation.stalledAfterHours },
      t.clock.now(),
    );
    expect(counts).toEqual({
      negotiations_expired: 0,
      versions_expired: 0,
      stalled_flagged: 0,
      idempotency_purged: 0,
      launch_jtis_purged: 0,
      magic_links_purged: 0,
      rate_windows_purged: 0,
    });
    // Seven steps (R13), each in its own transaction, so a failing step cannot undo an earlier one.
    expect(transactions).toBeGreaterThanOrEqual(7);
  });
});

describe('[polish] deadline expiry (T117, FR-022, T15)', () => {
  it('expires every overdue non-terminal negotiation, paused ones included, and nothing else', async () => {
    const open = (await openNegotiation(buyer, (await newListing()).id)).id as string;
    const paused = (await openNegotiation(buyer, (await newListing()).id)).id as string;
    expectStatus(
      await root.post(`/v1/admin/negotiations/${paused}/pause`, { reason: 'check' }),
      200,
    );
    const deal = (await reachDeal(seller, buyer, (await newListing()).id)).negotiationId;
    const closed = (await openNegotiation(buyer, (await newListing()).id)).id as string;
    expectStatus(await buyer.post(`/v1/negotiations/${closed}/decline`, { reason: 'no' }), 200);

    t.clock.advance(8 * DAY); // the default deadline is 7 days
    const counts = run();

    expect(counts.negotiations_expired).toBe(2);
    for (const nid of [open, paused]) {
      expect(row(nid)).toMatchObject({
        status: 'expired',
        outcome_reason: 'deadline',
        ended_at: t.clock.now(),
      });
      for (const who of [seller, buyer]) {
        expect(ofKind(await readAll(who), 'negotiation.expired', nid)).toHaveLength(1);
      }
      const entries = auditOf('negotiation.expire', nid);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actor_kind: 'system', actor_member_id: null });
      expect(JSON.parse(entries[0].detail).actor).toBe('system:maintenance');
    }
    // Terminal negotiations keep their outcome.
    expect(row(deal).status).toBe('approved');
    expect(row(closed)).toMatchObject({ status: 'no_deal', outcome_reason: 'declined' });
    expect(auditOf('negotiation.expire')).toHaveLength(2);

    // Both participants see `expired`; a second run changes nothing.
    expect((await getNegotiation(buyer, open)).status).toBe('expired');
    expect((await getNegotiation(seller, paused)).status).toBe('expired');
    const events = t.count('inbox_events');
    expect(run().negotiations_expired).toBe(0);
    expect(t.count('inbox_events')).toBe(events);
    expect(auditOf('negotiation.expire')).toHaveLength(2);
  });
});

describe('[polish] version expiry (T117, FR-024, T16)', () => {
  it('expires a current version and returns a provisional negotiation to negotiating, clearing endorsements and approvals', async () => {
    const listing = await newListing();
    const n = await openNegotiation(buyer, listing.id, {
      terms: terms({ expires_at: soon(HOUR) }),
    });
    const { id: nid } = n;
    // Endorse by both and approve once, all before the version expires.
    await buyer.post(`/v1/negotiations/${nid}/endorsements`, { version_no: 1 });
    await seller.post(`/v1/negotiations/${nid}/endorsements`, { version_no: 1 });
    expect((await getNegotiation(buyer, nid)).status).toBe('provisional');
    await approveOk(seller, nid, 1);
    const events = await readAll(buyer);
    expect(ofKind(events, 'version.expired', nid)).toEqual([]);

    t.clock.advance(2 * HOUR);
    const counts = run();

    expect(counts.versions_expired).toBe(1);
    expect(counts.negotiations_expired).toBe(0);
    expect(row(nid).status).toBe('negotiating');
    expect(t.row('SELECT status FROM proposal_versions WHERE negotiation_id = ?', nid)).toEqual({
      status: 'expired',
    });
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', nid)).toBe(0);
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NOT NULL', nid)).toBe(2);
    expect(
      t.count('decisions', "negotiation_id = ? AND kind = 'approve' AND cleared_at IS NULL", nid),
    ).toBe(0);
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'version.expired', nid)).toHaveLength(1);
    }
    expect(run().versions_expired).toBe(0);
    expect(ofKind(await readAll(buyer), 'version.expired', nid)).toHaveLength(1);
  });

  it('expires the current version of a plain negotiating negotiation without a status change', async () => {
    const n = await openNegotiation(buyer, (await newListing()).id, {
      terms: terms({ expires_at: soon(30 * MINUTE) }),
    });
    t.clock.advance(HOUR);
    expect(run().versions_expired).toBe(1);
    expect(row(n.id).status).not.toBe('provisional');
    expect(t.row('SELECT status FROM proposal_versions WHERE negotiation_id = ?', n.id)).toEqual({
      status: 'expired',
    });
  });
});

describe('[polish] stalled flag (T117, FR-042)', () => {
  it('flags a negotiation once after STALLED_AFTER_HOURS without a turn and audits it once', async () => {
    const stale = (await openNegotiation(buyer, (await newListing()).id)).id as string;
    t.clock.advance(30 * MINUTE);
    expect(run().stalled_flagged).toBe(0);
    expect(row(stale)).toMatchObject({ stalled_flag: 0, stalled_at: null });

    t.clock.advance(31 * MINUTE); // 61 minutes without a turn on `stale`
    const fresh = (await openNegotiation(buyer, (await newListing()).id)).id as string;
    expect(run().stalled_flagged).toBe(1);
    expect(row(stale)).toMatchObject({ stalled_flag: 1, stalled_at: t.clock.now() });
    expect(row(fresh)).toMatchObject({ stalled_flag: 0, stalled_at: null });
    const entries = auditOf('negotiation.stalled', stale);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actor_kind: 'system', visibility: 'admin' });
    expect(JSON.parse(entries[0].detail).actor).toBe('system:maintenance');

    // A second run adds nothing.
    t.clock.advance(MINUTE);
    const audits = t.count('audit_entries');
    expect(run()).toMatchObject({ stalled_flagged: 0, negotiations_expired: 0 });
    expect(t.count('audit_entries')).toBe(audits);
    expect(auditOf('negotiation.stalled')).toHaveLength(1);
    expect(row(stale).stalled_at).toBe(t.clock.now() - MINUTE);

    // The admin overview computes the rule at read time, flag or not.
    const overview = await root.get('/v1/admin/overview');
    expectStatus(overview, 200);
    expect(overview.data.stalled.map((n: Json) => n.id)).toEqual([stale]);
  });

  it('does not flag a negotiation with a recent turn', async () => {
    const { negotiationId } = await reachProvisional(seller, buyer, (await newListing()).id);
    t.clock.advance(30 * MINUTE);
    expect(run().stalled_flagged).toBe(0);
    expect(row(negotiationId).stalled_flag).toBe(0);
  });
});

describe('[polish] purges (T117, FR-042)', () => {
  it('purges idempotency records older than 24 hours and then accepts the key as a new request', async () => {
    const key = 'purge-me-1';
    const first = await seller.post('/v1/listings', listingBody({ title: 'First' }), {
      idempotencyKey: key,
    });
    expectStatus(first, 201);
    t.clock.advance(23 * HOUR);
    expect(run().idempotency_purged).toBe(0);
    const reused = await seller.post('/v1/listings', listingBody({ title: 'Second' }), {
      idempotencyKey: key,
    });
    expect(reused.status).toBe(422); // still remembered: same key, another body

    t.clock.advance(2 * HOUR); // 25 hours after the first request
    const before = t.count('idempotency_records');
    const counts = run();
    expect(counts.idempotency_purged).toBeGreaterThanOrEqual(1);
    expect(t.count('idempotency_records')).toBe(before - counts.idempotency_purged);
    expect(t.count('idempotency_records', 'created_at < ?', t.clock.now() - 24 * HOUR)).toBe(0);
    const again = await seller.post('/v1/listings', listingBody({ title: 'Second' }), {
      idempotencyKey: key,
    });
    expectStatus(again, 201);
    expect(again.data.id).not.toBe(first.data.id);
  });

  it('purges launch_jtis past their expiry and keeps live ones', async () => {
    const browser = new WebBrowser(t);
    const token = await launchToken(t, { sub: 'user:5' });
    await browser.get(`${WEB_IDENTITY.portalCallback}?token=${encodeURIComponent(token)}`);
    expect(t.count('launch_jtis')).toBe(1);
    expect(run().launch_jtis_purged).toBe(0);
    expect(t.count('launch_jtis')).toBe(1);

    t.clock.advance(10 * MINUTE);
    expect(run().launch_jtis_purged).toBe(1);
    expect(t.count('launch_jtis')).toBe(0);
  });

  it('purges expired magic links after 15 minutes and used ones at once', async () => {
    const invite = await issueInvite(root);
    await join(t, { code: invite.code, handle: 'newbie', email: 'newbie@example.test' });
    expect(t.count('magic_link_tokens', "purpose = 'verify_email'")).toBe(1);
    expect(run().magic_links_purged).toBe(0);

    t.clock.advance(20 * MINUTE);
    expect(run().magic_links_purged).toBe(1);
    expect(t.count('magic_link_tokens')).toBe(0);

    // A link that was used goes before it expires.
    const invite2 = await issueInvite(root);
    await join(t, { code: invite2.code, handle: 'second', email: 'second@example.test' });
    t.sqlite.prepare('UPDATE magic_link_tokens SET used_at = ?').run(t.clock.now());
    expect(run().magic_links_purged).toBe(1);
    expect(t.count('magic_link_tokens')).toBe(0);
  });

  it('purges rate-limit windows older than one day', async () => {
    const insert = t.sqlite.prepare(
      `INSERT INTO rate_limit_counters
         (community_id, credential_id, limit_key, scope_id, window_start, count, created_at)
       VALUES (?, ?, 'turns_per_hour', '', ?, 1, ?)`,
    );
    const now = t.clock.now();
    insert.run(t.config.communityId, seller.credentialId, now - 2 * DAY, now - 2 * DAY);
    insert.run(t.config.communityId, seller.credentialId, now - HOUR, now - HOUR);
    const before = t.count('rate_limit_counters');
    expect(run().rate_windows_purged).toBe(1);
    expect(t.count('rate_limit_counters')).toBe(before - 1);
    expect(t.count('rate_limit_counters', 'window_start = ?', now - HOUR)).toBe(1);
    expect(t.count('rate_limit_counters', 'window_start = ?', now - 2 * DAY)).toBe(0);
  });
});
