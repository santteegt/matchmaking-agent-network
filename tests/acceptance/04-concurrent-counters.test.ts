import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agent, extraCredential, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import {
  createListing,
  endorse,
  expectStatus,
  openNegotiation,
  propose,
  proposeOk,
  terms,
} from '../support/flows.js';

/**
 * Acceptance check 4 (T021): concurrent counters cannot create two current versions.
 *
 * Covers FR-019, FR-039 and the edge case "two counters arrive at the same time for the same current
 * version": exactly one becomes the next version, the others are refused as stale. All races use
 * `Promise.all` over `app.request` calls. Tag: [US1].
 */

vi.setConfig({ testTimeout: 60_000 });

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

/** A fresh listing and a negotiation at version 1 (authored by the buyer). */
async function negotiationAtV1(): Promise<string> {
  const listing = await createListing(seller, { availability: null });
  const n = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
  expect(n.current_version_no).toBe(1);
  return n.id;
}

/** Fires one counter per client at once, all citing `expected_version: 1`. */
function race(nid: string, clients: Client[]): Promise<ApiResponse[]> {
  return Promise.all(
    clients.map((c, i) =>
      propose(c, nid, 1, terms({ amount: `9.${60 + i}`, delivery: `racer ${i} delivery` })),
    ),
  );
}

function assertOneWinner(nid: string, clients: Client[], results: ApiResponse[]): void {
  const winners = results.map((r, i) => ({ r, i })).filter(({ r }) => r.status === 201);
  expect(
    results.map((r) => r.status).sort(),
    `statuses: ${results.map((r) => `${r.status} ${r.data?.code ?? ''}`).join(', ')}`,
  ).toEqual([201, ...Array(results.length - 1).fill(409)]);
  for (const r of results.filter((x) => x.status === 409)) {
    expect(r.data).toMatchObject({ code: 'stale_version', current_version_no: 2 });
  }

  const versions = t.rows<{ version_no: number; status: string; credential_id: string }>(
    'SELECT version_no, status, credential_id FROM proposal_versions WHERE negotiation_id = ? ORDER BY version_no',
    nid,
  );
  expect(versions.map((v) => [v.version_no, v.status])).toEqual([
    [1, 'superseded'],
    [2, 'current'],
  ]);
  expect(versions.filter((v) => v.status === 'current')).toHaveLength(1);
  const winner = winners[0];
  expect(versions[1]?.credential_id).toBe(clients[winner?.i ?? -1]?.credentialId);
  expect(t.row('SELECT current_version_no AS n FROM negotiations WHERE id = ?', nid)?.n).toBe(2);

  // Events exist only for the winner's version 2: one proposal.created per participant.
  expect(
    t.count(
      'inbox_events',
      "negotiation_id = ? AND kind = 'proposal.created' AND version_no = 2",
      nid,
    ),
  ).toBe(2);
  expect(t.count('inbox_events', "negotiation_id = ? AND kind = 'proposal.created'", nid)).toBe(4);
  expect(t.count('inbox_events', 'negotiation_id = ? AND version_no > 2', nid)).toBe(0);
}

describe('[US1] concurrent counters (check 4)', () => {
  it('two credentials of one member race on version 1: one 201, one 409 stale_version', async () => {
    const nid = await negotiationAtV1();
    const clients = [seller, extraCredential(t, seller)];
    assertOneWinner(nid, clients, await race(nid, clients));
  });

  it('the two participants race on version 1', async () => {
    const nid = await negotiationAtV1();
    const clients = [seller, buyer];
    assertOneWinner(nid, clients, await race(nid, clients));
  });

  it('five concurrent counters: exactly one wins', async () => {
    const nid = await negotiationAtV1();
    const clients = [seller, ...Array.from({ length: 4 }, () => extraCredential(t, seller))];
    assertOneWinner(nid, clients, await race(nid, clients));
  });

  it('holds over 20 repeated races', async () => {
    for (let i = 0; i < 20; i += 1) {
      const nid = await negotiationAtV1();
      const clients = i % 2 === 0 ? [seller, extraCredential(t, seller)] : [buyer, seller];
      assertOneWinner(nid, clients, await race(nid, clients));
    }
  });

  it('a loser that retries with the new version number succeeds as version 3', async () => {
    const nid = await negotiationAtV1();
    const clients = [seller, extraCredential(t, seller)];
    const results = await race(nid, clients);
    assertOneWinner(nid, clients, results);
    const loser = clients[results.findIndex((r) => r.status === 409)];
    await proposeOk(loser as Client, nid, 2, terms({ amount: '9.90' }));
    expect(t.count('proposal_versions', "negotiation_id = ? AND status = 'current'", nid)).toBe(1);
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(3);
  });

  it('an endorsement racing a counter lands on version 2 before it is superseded, or is refused; never counted on a superseded version', async () => {
    for (let i = 0; i < 20; i += 1) {
      const listing = await createListing(seller, { availability: null });
      const n = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
      await proposeOk(seller, n.id, 1, terms({ amount: '10.00' })); // version 2 by the seller

      const doEndorse = (): Promise<ApiResponse> => endorse(buyer, n.id, 2);
      const doCounter = (): Promise<ApiResponse> =>
        propose(seller, n.id, 2, terms({ amount: '9.80' }));
      let endorsement: ApiResponse;
      let counter: ApiResponse;
      if (i % 2 === 0) {
        [endorsement, counter] = await Promise.all([doEndorse(), doCounter()]);
      } else {
        [counter, endorsement] = await Promise.all([doCounter(), doEndorse()]);
      }

      expectStatus(counter, 201);
      expect([201, 409]).toContain(endorsement.status);
      if (endorsement.status === 409) expect(endorsement.data.code).toBe('version_not_current');

      // Whatever the order, the final state is: v3 current, v2 superseded, nobody endorsed v3, and
      // no uncleared endorsement is left on a superseded version.
      const versions = t.rows<{ version_no: number; status: string }>(
        'SELECT version_no, status FROM proposal_versions WHERE negotiation_id = ? ORDER BY version_no',
        n.id,
      );
      expect(versions.map((v) => [v.version_no, v.status])).toEqual([
        [1, 'superseded'],
        [2, 'superseded'],
        [3, 'current'],
      ]);
      expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', n.id)).toBe(0);
      expect(t.row('SELECT status FROM negotiations WHERE id = ?', n.id)?.status).toBe(
        'negotiating',
      );
      if (endorsement.status === 201) {
        // It was recorded on version 2 and then cleared by the counter.
        expect(
          t.count(
            'endorsements',
            'negotiation_id = ? AND version_no = 2 AND cleared_at IS NOT NULL',
            n.id,
          ),
        ).toBe(1);
      } else {
        expect(t.count('endorsements', 'negotiation_id = ?', n.id)).toBe(0);
      }
    }
  });
});
