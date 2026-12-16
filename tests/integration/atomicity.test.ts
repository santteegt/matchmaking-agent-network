import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// Relative on purpose: the workspace packages are not linked into the root node_modules.
import { createRepository, migrate, openDatabase, type Db } from '../../packages/db/src/index.js';
import { members } from '../../packages/db/src/schema.js';
import {
  emitEvent,
  writeAudit,
  type Actor,
  type UnitOfWork,
} from '../../packages/core/src/index.js';
import { createTestApp } from '../support/app.js';

/**
 * Atomicity (FR-039, constitution V): a mutation commits its state, its inbox events and its audit
 * entries together or not at all. `[foundation]` proves it at the unit-of-work level against the
 * real repositories; `[US1]` proves it through the HTTP app with an injected inbox fault.
 */

const COMMUNITY = 'testguild';
const NOW = 1_800_000_000_000;

function count(db: Db, table: string): number {
  return (db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe('[foundation] one unit of work', () => {
  let dir: string;
  let db: Db;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mm-atomic-'));
    db = openDatabase(join(dir, 'atomic.db'));
    migrate(db, { communityId: COMMUNITY, communityName: 'Test Guild' });
    for (const [id, handle] of [
      ['m-seller', 'seller'],
      ['m-buyer', 'buyer'],
    ] as const) {
      db.insert(members)
        .values({
          id,
          communityId: COMMUNITY,
          handle,
          status: 'active',
          role: 'member',
          admissionSource: 'invite',
          maxCredentials: 3,
          createdAt: NOW,
          updatedAt: NOW,
        })
        .run();
    }
  });

  afterEach(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const actor: Actor = {
    kind: 'agent',
    memberId: 'm-seller',
    credentialId: null,
    scopes: ['read', 'negotiate'],
    role: 'member',
    communityId: COMMUNITY,
  };

  let seq = 0;
  const writerDeps = {
    clock: { now: () => NOW },
    ids: { ulid: () => `01TEST${String(++seq).padStart(20, '0')}`, randomToken: () => 'tok' },
  };

  /** A state write, an audit entry and an inbox event, as every mutating use case does. */
  function mutate(uow: UnitOfWork) {
    // State write on the same connection, so it joins the open BEGIN IMMEDIATE transaction.
    db.update(members)
      .set({ contactAfterDeal: 'signal: seller', updatedAt: NOW + 1 })
      .run();
    writeAudit(
      uow,
      {
        actor,
        action: 'test.mutation',
        subjectKind: 'member',
        subjectId: 'm-seller',
        visibility: 'participants',
        detail: { step: 'state-written' },
        requestId: 'req-1',
      },
      writerDeps,
    );
    emitEvent(
      uow,
      {
        memberId: 'm-buyer',
        kind: 'message.posted',
        service: { note: 'hello' },
      },
      writerDeps,
    );
  }

  it('persists state, audit entry and inbox event together on success', () => {
    const repo = createRepository(db, COMMUNITY);
    repo.transactions.immediate((uow) => mutate(uow));

    expect(
      db.$client.prepare("SELECT contact_after_deal FROM members WHERE id = 'm-seller'").get(),
    ).toEqual({ contact_after_deal: 'signal: seller' });
    expect(count(db, 'audit_entries')).toBe(1);
    expect(count(db, 'inbox_events')).toBe(1);
    expect(db.$client.prepare("SELECT inbox_seq FROM members WHERE id = 'm-buyer'").get()).toEqual({
      inbox_seq: 1,
    });
    expect(db.$client.prepare('SELECT member_id, seq, kind FROM inbox_events').get()).toEqual({
      member_id: 'm-buyer',
      seq: 1,
      kind: 'message.posted',
    });
  });

  it('leaves no state row, no audit row and an unchanged inbox_seq when the inbox port throws', () => {
    const repo = createRepository(db, COMMUNITY);
    const failing = (uow: UnitOfWork): UnitOfWork => ({
      ...uow,
      inbox: {
        ...uow.inbox,
        allocateSeq: (memberId) => uow.inbox.allocateSeq(memberId),
        append: (event) => {
          // The sequence is allocated (members.inbox_seq written) before the append fails.
          uow.inbox.allocateSeq(event.memberId);
          throw new Error('injected inbox failure');
        },
      },
    });

    expect(() => repo.transactions.immediate((uow) => mutate(failing(uow)))).toThrow(
      'injected inbox failure',
    );

    expect(
      db.$client.prepare("SELECT contact_after_deal FROM members WHERE id = 'm-seller'").get(),
    ).toEqual({ contact_after_deal: null });
    expect(count(db, 'audit_entries')).toBe(0);
    expect(count(db, 'inbox_events')).toBe(0);
    expect(db.$client.prepare("SELECT inbox_seq FROM members WHERE id = 'm-buyer'").get()).toEqual({
      inbox_seq: 0,
    });

    // The connection is usable afterwards and the next success starts at seq 1.
    repo.transactions.immediate((uow) => mutate(uow));
    expect(db.$client.prepare("SELECT inbox_seq FROM members WHERE id = 'm-buyer'").get()).toEqual({
      inbox_seq: 1,
    });
  });

  it('allocates consecutive sequence numbers per member', () => {
    const repo = createRepository(db, COMMUNITY);
    repo.transactions.immediate((uow) => {
      mutate(uow);
      mutate(uow);
    });
    expect(
      (
        db.$client.prepare('SELECT seq FROM inbox_events ORDER BY seq').all() as { seq: number }[]
      ).map((r) => r.seq),
    ).toEqual([1, 2]);
  });
});

// ---------------------------------------------------------------------------------------------
// [US1]: through the HTTP app. Rows are seeded straight into the database so this block depends on
// the proposal and decision routes only, not on the listing and negotiation routes.
// ---------------------------------------------------------------------------------------------

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
type Faults = Record<string, (...args: unknown[]) => void>;

function newToken(): { token: string; hash: string; prefix: string } {
  const token = `mmk_${randomBytes(32).toString('base64url')}`;
  return {
    token,
    hash: createHash('sha256').update(token).digest('hex'),
    prefix: token.slice(0, 8),
  };
}

/** Normalises the two shapes `t.request` may return: a fetch `Response` or `{ status, body }`. */
async function call(
  t: TestApp,
  method: string,
  path: string,
  opts: { token: string; body?: unknown; idempotencyKey?: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = (await (
    t.request as unknown as (m: string, p: string, o: unknown) => Promise<unknown>
  )(method, path, opts)) as { status: number; json?: () => Promise<unknown>; body?: unknown };
  const body = typeof res.json === 'function' ? await res.json() : res.body;
  return { status: res.status, body: (body ?? {}) as Record<string, unknown> };
}

describe('[US1] atomicity through the HTTP app', () => {
  let t: TestApp;
  let faults: Faults;
  const sellerKey = newToken();
  const buyerKey = newToken();

  const terms = (quantity: number) => ({
    expected_version: 0,
    terms: {
      price: { amount: '10', currency: 'USD' },
      quantity,
      delivery: 'pickup in town',
      conditions: 'cash on pickup',
    },
  });

  beforeEach(async () => {
    faults = {};
    t = await createTestApp({ faults } as Parameters<typeof createTestApp>[0]);
    const c = t.config.communityId ?? COMMUNITY;
    const raw = t.db.$client;
    const now = t.clock.now();
    for (const [id, handle] of [
      ['m-seller', 'seller'],
      ['m-buyer', 'buyer'],
    ] as const) {
      raw
        .prepare(
          `INSERT INTO members (id, community_id, handle, status, role, admission_source,
             max_credentials, created_at, updated_at) VALUES (?, ?, ?, 'active', 'member', 'invite', 3, ?, ?)`,
        )
        .run(id, c, handle, now, now);
    }
    for (const [id, memberId, key] of [
      ['c-seller', 'm-seller', sellerKey],
      ['c-buyer', 'm-buyer', buyerKey],
    ] as const) {
      raw
        .prepare(
          `INSERT INTO credentials (id, community_id, member_id, kind, token_hash, token_prefix, scopes, created_at)
           VALUES (?, ?, ?, 'agent', ?, ?, '["read","listings:write","negotiate","decide"]', ?)`,
        )
        .run(id, c, memberId, key.hash, key.prefix, now);
    }
    raw
      .prepare(
        `INSERT INTO listings (id, community_id, owner_member_id, side, kind, title, description, tags,
           price_amount, currency, availability_remaining, status, created_by_credential_id, created_at, updated_at)
         VALUES ('l-1', ?, 'm-seller', 'offer', 'product', 'Widget', 'A widget', '[]', '10', 'USD', 5,
           'active', 'c-seller', ?, ?)`,
      )
      .run(c, now, now);
  });

  afterEach(async () => {
    await t.close();
  });

  function seedNegotiation(status: string, currentVersionNo: number): void {
    const c = t.config.communityId ?? COMMUNITY;
    const now = t.clock.now();
    t.db.$client
      .prepare(
        `INSERT INTO negotiations (id, community_id, listing_id, owner_member_id, counterparty_member_id,
           status, deadline_at, max_versions, current_version_no, last_turn_at, created_at, updated_at)
         VALUES ('n-1', ?, 'l-1', 'm-seller', 'm-buyer', ?, ?, 12, ?, ?, ?, ?)`,
      )
      .run(c, status, now + 7 * 86_400_000, currentVersionNo, now, now, now);
  }

  /** Version 1 by the buyer, endorsed by both, with the seller's approval already recorded. */
  function seedProvisional(): void {
    const c = t.config.communityId ?? COMMUNITY;
    const now = t.clock.now();
    const raw = t.db.$client;
    seedNegotiation('provisional', 1);
    raw
      .prepare(
        `INSERT INTO proposal_versions (id, community_id, negotiation_id, version_no, author_member_id,
           credential_id, price_amount, currency, quantity, delivery, conditions, expires_at,
           terms_canonical, terms_hash, status, created_at)
         VALUES ('v-1', ?, 'n-1', 1, 'm-buyer', 'c-buyer', '10', 'USD', 2, 'pickup', 'none', ?,
           '{"currency":"USD","price":"10","quantity":2}', 'hash', 'current', ?)`,
      )
      .run(c, now + 86_400_000, now);
    for (const [id, memberId, credId] of [
      ['e-1', 'm-buyer', 'c-buyer'],
      ['e-2', 'm-seller', 'c-seller'],
    ]) {
      raw
        .prepare(
          `INSERT INTO endorsements (id, community_id, negotiation_id, version_id, version_no, member_id,
             credential_id, created_at) VALUES (?, ?, 'n-1', 'v-1', 1, ?, ?, ?)`,
        )
        .run(id, c, memberId, credId, now);
    }
    raw
      .prepare(
        `INSERT INTO decisions (id, community_id, negotiation_id, version_id, version_no, member_id, kind,
           reported_by_credential_id, via, created_at)
         VALUES ('d-1', ?, 'n-1', 'v-1', 1, 'm-seller', 'approve', 'c-seller', 'agent_report', ?)`,
      )
      .run(c, now);
  }

  function snapshot() {
    const raw = t.db.$client;
    const n = (table: string) => count(t.db, table);
    return {
      versions: n('proposal_versions'),
      audit: n('audit_entries'),
      inbox: n('inbox_events'),
      idempotency: n('idempotency_records'),
      decisions: n('decisions'),
      deals: n('deals'),
      negotiation: raw
        .prepare("SELECT status, current_version_no FROM negotiations WHERE id = 'n-1'")
        .get(),
      inboxSeq: raw.prepare('SELECT id, inbox_seq FROM members ORDER BY id').all(),
      availability: raw
        .prepare("SELECT availability_remaining, status FROM listings WHERE id = 'l-1'")
        .get(),
    };
  }

  it('a failing inbox append for proposal.created rolls back the proposal, audit and idempotency record', async () => {
    seedNegotiation('open', 0);
    const before = snapshot();
    faults['inbox.append'] = (event) => {
      if ((event as { kind?: string }).kind === 'proposal.created') {
        throw new Error('injected inbox failure');
      }
    };

    const key = 'atomicity-proposal-1';
    const failed = await call(t, 'POST', '/v1/negotiations/n-1/proposals', {
      token: buyerKey.token,
      body: terms(1),
      idempotencyKey: key,
    });
    expect(failed.status).toBe(500);
    expect(failed.body.code).toBe('internal');

    expect(snapshot()).toEqual(before);
    expect(snapshot().versions).toBe(0);
    expect(snapshot().idempotency).toBe(0);

    // Remove the fault: the same key now succeeds, once, and replays on a further retry.
    delete faults['inbox.append'];
    const retried = await call(t, 'POST', '/v1/negotiations/n-1/proposals', {
      token: buyerKey.token,
      body: terms(1),
      idempotencyKey: key,
    });
    expect(retried.status).toBe(201);
    const after = snapshot();
    expect(after.versions).toBe(1);
    expect(after.negotiation).toEqual({ status: 'negotiating', current_version_no: 1 });
    expect(after.audit).toBeGreaterThan(0);
    expect(after.inbox).toBeGreaterThan(0);
    expect(after.idempotency).toBe(1);

    const replay = await call(t, 'POST', '/v1/negotiations/n-1/proposals', {
      token: buyerKey.token,
      body: terms(1),
      idempotencyKey: key,
    });
    expect(replay.status).toBe(201);
    expect(snapshot().versions).toBe(1);
    expect(snapshot().audit).toBe(after.audit);
  });

  it('a failing inbox append for deal.approved rolls back the second approval', async () => {
    seedProvisional();
    const before = snapshot();
    expect(before.negotiation).toEqual({ status: 'provisional', current_version_no: 1 });
    expect(before.availability).toEqual({ availability_remaining: 5, status: 'active' });
    faults['inbox.append'] = (event) => {
      if ((event as { kind?: string }).kind === 'deal.approved') {
        throw new Error('injected inbox failure');
      }
    };

    const key = 'atomicity-approve-1';
    const failed = await call(t, 'POST', '/v1/negotiations/n-1/decisions', {
      token: buyerKey.token,
      body: { kind: 'approve', version_no: 1 },
      idempotencyKey: key,
    });
    expect(failed.status).toBe(500);

    // No deal, no second approval, availability and status untouched, nothing else written.
    expect(snapshot()).toEqual(before);
    expect(snapshot().deals).toBe(0);
    expect(snapshot().negotiation).toEqual({ status: 'provisional', current_version_no: 1 });
    expect(snapshot().availability).toEqual({ availability_remaining: 5, status: 'active' });

    delete faults['inbox.append'];
    const retried = await call(t, 'POST', '/v1/negotiations/n-1/decisions', {
      token: buyerKey.token,
      body: { kind: 'approve', version_no: 1 },
      idempotencyKey: key,
    });
    expect(retried.status).toBe(201);
    const after = snapshot();
    expect(after.deals).toBe(1);
    expect(after.negotiation).toEqual({ status: 'approved', current_version_no: 1 });
    expect(after.availability).toEqual({ availability_remaining: 3, status: 'active' });
    expect(after.idempotency).toBe(1);
  });
});
