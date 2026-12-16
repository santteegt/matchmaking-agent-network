import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDEMPOTENCY_WINDOW_MS } from '@mm/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';
import { createRepository } from './repository.js';
import { communities, credentials, members } from './schema.js';
import { openDatabase, type Db } from './transaction.js';

const NOW = 1_800_000_000_000;

let dir: string;
let db: Db;

function addMember(communityId: string, id: string, handle: string) {
  db.insert(members)
    .values({
      id,
      communityId,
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

function addCredential(communityId: string, id: string, memberId: string, tokenHash: string) {
  db.insert(credentials)
    .values({
      id,
      communityId,
      memberId,
      kind: 'agent',
      tokenHash,
      tokenPrefix: 'mmk_abcd',
      scopes: ['read', 'negotiate'],
      createdAt: NOW,
    })
    .run();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mm-repo-'));
  db = openDatabase(join(dir, 'repo.db'));
  migrate(db, { communityId: 'alpha', communityName: 'Alpha', now: NOW });
  // A second tenant, inserted directly: migrate() seeds one community per database.
  db.insert(communities).values({ id: 'beta', name: 'Beta', createdAt: NOW }).run();
  addMember('alpha', 'm-a', 'ada');
  addMember('beta', 'm-b', 'bob');
  addCredential('alpha', 'c-a', 'm-a', 'hash-a');
  addCredential('beta', 'c-b', 'm-b', 'hash-b');
});

afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('createRepository: community scoping (FR-041)', () => {
  it('finds members and credentials of its own community only', () => {
    const alpha = createRepository(db, 'alpha').transactions;
    alpha.read((uow) => {
      expect(uow.auth.findMemberByHandle('ada')?.id).toBe('m-a');
      expect(uow.auth.findMemberById('m-a')?.handle).toBe('ada');
      expect(uow.auth.findCredentialByTokenHash('hash-a')?.scopes).toEqual(['read', 'negotiate']);
      expect(uow.auth.findMemberByHandle('bob')).toBeNull();
      expect(uow.auth.findMemberById('m-b')).toBeNull();
      expect(uow.auth.findCredentialByTokenHash('hash-b')).toBeNull();
    });
    createRepository(db, 'beta').transactions.read((uow) => {
      expect(uow.auth.findMemberById('m-a')).toBeNull();
      expect(uow.auth.findMemberByHandle('bob')?.id).toBe('m-b');
    });
  });

  it('refuses to allocate an inbox sequence for a member of another community', () => {
    const alpha = createRepository(db, 'alpha').transactions;
    expect(() => alpha.immediate((uow) => uow.inbox.allocateSeq('m-b'))).toThrow(/unknown member/);
  });

  it('stamps the repository community on audit entries, events, records and counters', () => {
    const alpha = createRepository(db, 'alpha').transactions;
    alpha.immediate((uow) => {
      uow.audit.append({
        id: 'a1',
        at: NOW,
        actorKind: 'system',
        actorMemberId: null,
        actorCredentialId: null,
        action: 'x',
        subjectKind: 'member',
        subjectId: 'm-a',
        negotiationId: null,
        visibility: 'admin',
        detail: { actor: 'system:maintenance' },
        untrusted: null,
        requestId: null,
      });
      uow.inbox.append({
        id: 'i1',
        createdAt: NOW,
        memberId: 'm-a',
        kind: 'message.posted',
        payload: { service: {} },
      });
      uow.idempotency.put({
        credentialId: 'c-a',
        key: 'k',
        requestFingerprint: 'f',
        responseStatus: 201,
        responseBody: '{}',
        responseHash: 'h',
        createdAt: NOW,
      });
      uow.rateLimit.increment({
        credentialId: 'c-a',
        limitKey: 'turns',
        scopeId: '',
        windowStart: NOW,
      });
    });
    for (const table of [
      'audit_entries',
      'inbox_events',
      'idempotency_records',
      'rate_limit_counters',
    ]) {
      expect(db.$client.prepare(`SELECT DISTINCT community_id FROM ${table}`).all()).toEqual([
        { community_id: 'alpha' },
      ]);
    }
  });
});

describe('createRepository: ports', () => {
  it('allocates consecutive per-member inbox sequences and returns the stored event', () => {
    const { transactions } = createRepository(db, 'alpha');
    const events = transactions.immediate((uow) =>
      [1, 2, 3].map((n) =>
        uow.inbox.append({
          id: `i${n}`,
          createdAt: NOW + n,
          memberId: 'm-a',
          kind: 'proposal.created',
          negotiationId: null,
          versionNo: n,
          action: 'your_turn',
          payload: { service: { n }, untrusted: { body: 'hi' } },
        }),
      ),
    );
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[2]).toMatchObject({
      id: 'i3',
      communityId: 'alpha',
      memberId: 'm-a',
      kind: 'proposal.created',
      action: 'your_turn',
      versionNo: 3,
      payload: { service: { n: 3 }, untrusted: { body: 'hi' } },
      firstDeliveredAt: null,
      receivedAt: null,
      ownerNotifiedAt: null,
      decidedAt: null,
      requeueOf: null,
    });
    expect(transactions.read((uow) => uow.inbox.allocateSeq('m-a'))).toBe(4);
  });

  it('round-trips idempotency records and refuses a duplicate key', () => {
    const { transactions } = createRepository(db, 'alpha');
    const record = {
      credentialId: 'c-a',
      key: 'key-1',
      requestFingerprint: 'fp',
      responseStatus: 201,
      responseBody: '{"ok":true}',
      responseHash: 'rh',
      createdAt: NOW,
    };
    expect(transactions.immediate((uow) => uow.idempotency.get('c-a', 'key-1', NOW))).toBeNull();
    transactions.immediate((uow) => uow.idempotency.put(record));
    expect(transactions.immediate((uow) => uow.idempotency.get('c-a', 'key-1', NOW))).toEqual(
      record,
    );
    expect(transactions.immediate((uow) => uow.idempotency.get('c-a', 'other', NOW))).toBeNull();
    expect(() => transactions.immediate((uow) => uow.idempotency.put(record))).toThrow();
  });

  it('ignores an idempotency record from 24 hours ago and replaces it (review D8)', () => {
    const { transactions } = createRepository(db, 'alpha');
    const record = {
      credentialId: 'c-a',
      key: 'key-old',
      requestFingerprint: 'fp',
      responseStatus: 201,
      responseBody: '{"ok":true}',
      responseHash: 'rh',
      createdAt: NOW,
    };
    transactions.immediate((uow) => uow.idempotency.put(record));
    const later = NOW + IDEMPOTENCY_WINDOW_MS;
    expect(
      transactions.immediate((uow) => uow.idempotency.get('c-a', 'key-old', later - 1)),
    ).toEqual(record);
    expect(
      transactions.immediate((uow) => uow.idempotency.get('c-a', 'key-old', later)),
    ).toBeNull();
    const fresh = { ...record, requestFingerprint: 'fp2', createdAt: later };
    transactions.immediate((uow) => uow.idempotency.put(fresh));
    expect(transactions.immediate((uow) => uow.idempotency.get('c-a', 'key-old', later))).toEqual(
      fresh,
    );
  });

  it('counts rate-limit windows independently', () => {
    const { transactions } = createRepository(db, 'alpha');
    const key = { credentialId: 'c-a', limitKey: 'turns_per_hour', scopeId: '', windowStart: NOW };
    transactions.immediate((uow) => {
      expect(uow.rateLimit.get(key)).toBe(0);
      expect(uow.rateLimit.increment(key)).toBe(1);
      expect(uow.rateLimit.increment(key)).toBe(2);
      expect(uow.rateLimit.increment({ ...key, windowStart: NOW + 3_600_000 })).toBe(1);
      expect(uow.rateLimit.increment({ ...key, scopeId: 'n-1' })).toBe(1);
      expect(uow.rateLimit.get(key)).toBe(2);
    });
  });

  it('rolls back every port together when the function throws', () => {
    const { transactions } = createRepository(db, 'alpha');
    expect(() =>
      transactions.immediate((uow) => {
        uow.inbox.append({
          id: 'i1',
          createdAt: NOW,
          memberId: 'm-a',
          kind: 'message.posted',
          payload: { service: {} },
        });
        uow.rateLimit.increment({
          credentialId: 'c-a',
          limitKey: 'k',
          scopeId: '',
          windowStart: NOW,
        });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.$client.prepare('SELECT count(*) AS n FROM inbox_events').get()).toEqual({ n: 0 });
    expect(db.$client.prepare('SELECT count(*) AS n FROM rate_limit_counters').get()).toEqual({
      n: 0,
    });
    expect(db.$client.prepare("SELECT inbox_seq FROM members WHERE id = 'm-a'").get()).toEqual({
      inbox_seq: 0,
    });
  });
});
