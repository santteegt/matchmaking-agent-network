import { openDatabase } from '@mm/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkUnreadEvents } from '../../apps/service/src/pilot/pilotCheck.js';
import { agent, webMember, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY, HOUR, MINUTE } from '../support/clock.js';
import { createListing, expectStatus, openNegotiation } from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * The SC-005 close-out check: inbox events still unacknowledged although
 * their member's agent checked in after they were created. Read only.
 */

let t: TestApp;
let seller: Client;
let buyer: Client;

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
});

afterEach(async () => {
  await t.close();
});

const check = (since?: number | null) => checkUnreadEvents(t.db, since ?? null, t.clock.now());

async function openOne(title = 'Lamp'): Promise<void> {
  const l: Json = await createListing(seller, { title, availability: null });
  await openNegotiation(buyer, l.id);
}

describe('[SC-005] checkUnreadEvents', () => {
  it('a clean history, read and acknowledged by the agent, gives 0 and sc_005_met', async () => {
    await openOne();
    t.clock.advance(MINUTE);
    expectStatus(await seller.get('/v1/home'), 200);
    const events = await readAll(seller);
    expect(events.length).toBeGreaterThan(0);
    expectStatus(await seller.post('/v1/inbox/ack', { up_to: events.at(-1)?.seq }), 200);
    // The buyer has events of its own (none yet unread by design): check in and acknowledge too.
    const mine = await readAll(buyer);
    if (mine.length > 0)
      expectStatus(await buyer.post('/v1/inbox/ack', { up_to: mine.at(-1)?.seq }), 200);
    expectStatus(await buyer.get('/v1/home'), 200);

    const r = check();
    expect(r.events_total).toBeGreaterThan(0);
    expect(r.events_acknowledged).toBe(r.events_total);
    expect(r.unread_past_checkin).toBe(0);
    expect(r.members_with_unread_past_checkin).toEqual([]);
    expect(r.sc_005_met).toBe(true);
    expect(r.since).toBeNull();
  });

  it('an event followed by a check-in without acknowledgement is counted with handle and kind', async () => {
    await openOne();
    t.clock.advance(MINUTE);
    expectStatus(await seller.get('/v1/home'), 200); // checks in, acknowledges nothing

    const r = check();
    expect(r.unread_past_checkin).toBeGreaterThan(0);
    expect(r.sc_005_met).toBe(false);
    const row = r.members_with_unread_past_checkin.find((m) => m.handle === 'moonfox');
    expect(row).toBeDefined();
    expect(row?.count).toBe(r.unread_past_checkin);
    expect(row?.kinds).toContain('negotiation.opened');
    expect(JSON.stringify(r)).not.toMatch(/@|email/i);
  });

  it('an event created after the last check-in is "agent not back yet", not a failure', async () => {
    expectStatus(await seller.get('/v1/home'), 200); // the check-in comes first
    t.clock.advance(HOUR);
    await openOne();

    const r = check();
    expect(r.unread_agent_not_back_yet).toBeGreaterThan(0);
    expect(r.unread_past_checkin).toBe(0);
    expect(r.sc_005_met).toBe(true);
  });

  it('events of a member with no agent credential count as web-only, informational', async () => {
    const web = webMember(t, { handle: 'webowl' });
    const l: Json = await createListing(web as unknown as Client, {
      title: 'Web item',
      availability: null,
    });
    await openNegotiation(buyer, l.id);
    t.clock.advance(HOUR);

    const r = check();
    expect(r.unread_web_only).toBeGreaterThan(0);
    expect(r.unread_past_checkin).toBe(0);
    expect(r.sc_005_met).toBe(true);
  });

  it('since leaves out older events', async () => {
    await openOne('Old');
    t.clock.advance(2 * DAY);
    const cut = t.clock.now();
    t.clock.advance(MINUTE);
    await openOne('New');

    const all = check();
    const recent = check(cut);
    expect(recent.events_total).toBeGreaterThan(0);
    expect(recent.events_total).toBeLessThan(all.events_total);
    expect(recent.since).toBe(new Date(cut).toISOString());
  });

  it('writes nothing and works on a read-only handle', async () => {
    await openOne();
    t.clock.advance(MINUTE);
    expectStatus(await seller.get('/v1/home'), 200);
    const tables = (
      t.rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      ) ?? []
    ).map((r) => r.name);
    const counts = (): Record<string, number> =>
      Object.fromEntries(tables.map((n) => [n, t.count(n)]));
    const checkins = () =>
      t.rows('SELECT id, last_checkin_at, previous_checkin_at FROM credentials');
    const before = {
      counts: counts(),
      checkins: checkins(),
      inbox: t.rows('SELECT * FROM inbox_events'),
    };

    const ro = openDatabase(t.dbPath, { readonly: true });
    try {
      const r = checkUnreadEvents(ro, null, t.clock.now());
      expect(r.events_total).toBeGreaterThan(0);
      expect(() => ro.$client.exec('DELETE FROM inbox_events')).toThrow();
    } finally {
      ro.$client.close();
    }
    expect({
      counts: counts(),
      checkins: checkins(),
      inbox: t.rows('SELECT * FROM inbox_events'),
    }).toEqual(before);
  });
});
