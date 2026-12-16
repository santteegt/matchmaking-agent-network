import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// Relative on purpose: the workspace packages are not linked into the root node_modules.
import { MIGRATIONS_FOLDER, migrate, openDatabase, type Db } from '../../packages/db/src/index.js';

/**
 * Schema-level guarantees (constitution V and VI; FR-001, FR-018, FR-019, FR-024): tenancy columns,
 * immutability triggers, uniqueness and CHECK constraints, exercised with raw SQL against a freshly
 * migrated file so they hold no matter which code writes.
 */

const COMMUNITY = 'testguild';
const NOW = 1_800_000_000_000;

const EXPECTED_TABLES = [
  'audit_entries',
  'communities',
  'credentials',
  'decisions',
  'deals',
  'endorsements',
  'idempotency_records',
  'inbox_events',
  'invites',
  'launch_jtis',
  'listings',
  'magic_link_tokens',
  'members',
  'messages',
  'negotiations',
  'private_policies',
  'proposal_versions',
  'rate_limit_counters',
];

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mm-schema-'));
  db = openDatabase(join(dir, 'schema.db'));
  migrate(db, { communityId: COMMUNITY, communityName: 'Test Guild' });
});

afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

type Row = Record<string, unknown>;

/** Inserts a row with `community_id` filled in; `values` are bound as parameters. */
function insert(table: string, values: Row): void {
  const row: Row = { community_id: COMMUNITY, ...values };
  const cols = Object.keys(row);
  db.$client
    .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
}

function exec(sql: string, ...params: unknown[]): void {
  db.$client.prepare(sql).run(...params);
}

function one<T = Row>(sql: string, ...params: unknown[]): T {
  return db.$client.prepare(sql).get(...params) as T;
}

function count(table: string): number {
  return one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).n;
}

function member(id: string, extra: Row = {}): string {
  insert('members', {
    id,
    handle: id,
    status: 'active',
    role: 'member',
    admission_source: 'invite',
    max_credentials: 3,
    created_at: NOW,
    updated_at: NOW,
    ...extra,
  });
  return id;
}

function credential(id: string, memberId: string, extra: Row = {}): string {
  insert('credentials', {
    id,
    member_id: memberId,
    kind: 'agent',
    token_hash: `hash-${id}`,
    token_prefix: 'mmk_abcd',
    scopes: '["read"]',
    created_at: NOW,
    ...extra,
  });
  return id;
}

function listing(id: string, ownerId: string, credentialId: string, extra: Row = {}): string {
  insert('listings', {
    id,
    owner_member_id: ownerId,
    side: 'offer',
    kind: 'product',
    title: 'Widget',
    description: 'A widget',
    tags: '[]',
    status: 'active',
    created_by_credential_id: credentialId,
    created_at: NOW,
    updated_at: NOW,
    ...extra,
  });
  return id;
}

function negotiation(
  id: string,
  listingId: string,
  ownerId: string,
  counterpartyId: string,
  extra: Row = {},
): string {
  insert('negotiations', {
    id,
    listing_id: listingId,
    owner_member_id: ownerId,
    counterparty_member_id: counterpartyId,
    status: 'open',
    deadline_at: NOW + 7 * 86_400_000,
    max_versions: 12,
    last_turn_at: NOW,
    created_at: NOW,
    updated_at: NOW,
    ...extra,
  });
  return id;
}

function version(
  id: string,
  negotiationId: string,
  versionNo: number,
  authorId: string,
  credentialId: string,
  extra: Row = {},
): string {
  insert('proposal_versions', {
    id,
    negotiation_id: negotiationId,
    version_no: versionNo,
    author_member_id: authorId,
    credential_id: credentialId,
    price_amount: '10',
    currency: 'USD',
    quantity: 1,
    delivery: 'pickup',
    conditions: 'none',
    expires_at: NOW + 86_400_000,
    terms_canonical: '{"price":"10"}',
    terms_hash: 'abc',
    status: 'current',
    created_at: NOW,
    ...extra,
  });
  return id;
}

/** Two members, their credentials, one listing and one open negotiation. */
function world() {
  const seller = member('seller');
  const buyer = member('buyer');
  const sellerCred = credential('cred-seller', seller);
  const buyerCred = credential('cred-buyer', buyer);
  const l = listing('listing-1', seller, sellerCred);
  const n = negotiation('neg-1', l, seller, buyer);
  return { seller, buyer, sellerCred, buyerCred, listing: l, negotiation: n };
}

describe('[foundation] tenancy (constitution VI, FR-001)', () => {
  it('has the 18 tables and seeds exactly one community row', () => {
    const tables = (
      db.$client
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table'
           AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_drizzle%' ESCAPE '\\'`,
        )
        .all() as { name: string }[]
    )
      .map((r) => r.name)
      .sort();
    expect(tables).toEqual([...EXPECTED_TABLES].sort());
    expect(count('communities')).toBe(1);
    expect(one('SELECT id, name FROM communities')).toMatchObject({
      id: COMMUNITY,
      name: 'Test Guild',
    });
  });

  it('every table except communities has community_id NOT NULL', () => {
    for (const table of EXPECTED_TABLES.filter((t) => t !== 'communities')) {
      const cols = db.$client.prepare(`PRAGMA table_info(${table})`).all() as {
        name: string;
        notnull: number;
      }[];
      const col = cols.find((c) => c.name === 'community_id');
      expect(col, `${table}.community_id exists`).toBeDefined();
      expect(col?.notnull, `${table}.community_id is NOT NULL`).toBe(1);
    }
  });

  it('refuses a row whose community_id references no community', () => {
    expect(() => member('ghost', { community_id: 'nope' })).toThrow(/FOREIGN KEY/);
  });

  it('migrate is idempotent and keeps one community row', () => {
    migrate(db, { communityId: COMMUNITY, communityName: 'Renamed Guild' });
    expect(count('communities')).toBe(1);
    expect(one<{ name: string }>('SELECT name FROM communities').name).toBe('Renamed Guild');
  });

  it('migrate refuses a second community id on the same database', () => {
    expect(() => migrate(db, { communityId: 'other', communityName: 'Other' })).toThrow(
      /one community/i,
    );
    expect(count('communities')).toBe(1);
  });
});

describe('[foundation] terminal negotiations are immutable (FR-024)', () => {
  it.each(['approved', 'no_deal', 'expired', 'closed'])(
    'aborts any update of a %s negotiation',
    (status) => {
      const w = world();
      exec('UPDATE negotiations SET status = ? WHERE id = ?', status, w.negotiation);
      expect(() =>
        exec('UPDATE negotiations SET outcome_note = ? WHERE id = ?', 'late', w.negotiation),
      ).toThrow(/immutable/);
      expect(() =>
        exec("UPDATE negotiations SET status = 'open' WHERE id = ?", w.negotiation),
      ).toThrow(/immutable/);
      expect(one<{ status: string }>('SELECT status FROM negotiations').status).toBe(status);
    },
  );

  it.each(['open', 'negotiating', 'needs_guidance', 'provisional', 'paused'])(
    'allows updating a %s negotiation, including the move to a terminal state',
    (status) => {
      const w = world();
      exec('UPDATE negotiations SET status = ? WHERE id = ?', status, w.negotiation);
      exec('UPDATE negotiations SET last_turn_at = ? WHERE id = ?', NOW + 1, w.negotiation);
      exec("UPDATE negotiations SET status = 'closed' WHERE id = ?", w.negotiation);
      expect(one<{ status: string }>('SELECT status FROM negotiations').status).toBe('closed');
    },
  );
});

describe('[foundation] history rows are never deleted or un-cleared (review D11)', () => {
  it.each(['open', 'negotiating', 'provisional', 'approved', 'expired', 'closed'])(
    'aborts deleting a %s negotiation',
    (status) => {
      const w = world();
      exec('UPDATE negotiations SET status = ? WHERE id = ?', status, w.negotiation);
      expect(() => exec('DELETE FROM negotiations WHERE id = ?', w.negotiation)).toThrow(
        /never deleted/,
      );
      expect(count('negotiations')).toBe(1);
    },
  );

  it('aborts deleting proposal versions, endorsements and decisions', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    insert('endorsements', {
      id: 'e1',
      negotiation_id: w.negotiation,
      version_id: 'v1',
      version_no: 1,
      member_id: w.seller,
      credential_id: w.sellerCred,
      created_at: NOW,
    });
    insert('decisions', {
      id: 'd1',
      negotiation_id: w.negotiation,
      version_id: 'v1',
      version_no: 1,
      member_id: w.seller,
      kind: 'approve',
      reported_by_credential_id: w.sellerCred,
      via: 'agent_report',
      created_at: NOW,
    });
    expect(() => exec("DELETE FROM proposal_versions WHERE id = 'v1'")).toThrow(/never deleted/);
    expect(() => exec("DELETE FROM endorsements WHERE id = 'e1'")).toThrow(/never deleted/);
    expect(() => exec("DELETE FROM decisions WHERE id = 'd1'")).toThrow(/never deleted/);
    expect([count('proposal_versions'), count('endorsements'), count('decisions')]).toEqual([
      1, 1, 1,
    ]);
  });

  it('allows clearing an endorsement or a decision once and refuses un-clearing or moving it', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    insert('endorsements', {
      id: 'e1',
      negotiation_id: w.negotiation,
      version_id: 'v1',
      version_no: 1,
      member_id: w.seller,
      credential_id: w.sellerCred,
      created_at: NOW,
    });
    insert('decisions', {
      id: 'd1',
      negotiation_id: w.negotiation,
      version_id: 'v1',
      version_no: 1,
      member_id: w.seller,
      kind: 'approve',
      reported_by_credential_id: w.sellerCred,
      via: 'agent_report',
      created_at: NOW,
    });
    for (const table of ['endorsements', 'decisions']) {
      const id = table === 'endorsements' ? 'e1' : 'd1';
      exec(`UPDATE ${table} SET cleared_at = ? WHERE id = ?`, NOW + 1, id);
      expect(() => exec(`UPDATE ${table} SET cleared_at = NULL WHERE id = ?`, id)).toThrow(
        /stays cleared/,
      );
      expect(() => exec(`UPDATE ${table} SET cleared_at = ? WHERE id = ?`, NOW + 2, id)).toThrow(
        /stays cleared/,
      );
      expect(one<{ cleared_at: number }>(`SELECT cleared_at FROM ${table}`).cleared_at).toBe(
        NOW + 1,
      );
    }
  });
});

describe('[foundation] proposal versions are immutable (FR-018)', () => {
  const immutableColumns: [string, unknown][] = [
    ['price_amount', '11'],
    ['currency', 'EUR'],
    ['quantity', 2],
    ['scope', 'changed'],
    ['delivery', 'changed'],
    ['conditions', 'changed'],
    ['expires_at', NOW + 1],
    ['terms_canonical', '{}'],
    ['terms_hash', 'other'],
    ['version_no', 9],
    ['author_member_id', 'seller'],
    ['negotiation_id', 'neg-2'],
    ['supersedes_version_no', 1],
    ['created_at', NOW + 1],
  ];

  function seeded() {
    const w = world();
    // A second negotiation so negotiation_id has a valid target for the update attempt.
    negotiation('neg-2', w.listing, w.seller, member('other'));
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    return w;
  }

  it.each(immutableColumns)('aborts an update of %s', (column, value) => {
    seeded();
    expect(() => exec(`UPDATE proposal_versions SET ${column} = ? WHERE id = 'v1'`, value)).toThrow(
      /proposal_versions/,
    );
    expect(
      one<{ status: string }>("SELECT status FROM proposal_versions WHERE id = 'v1'").status,
    ).toBe('current');
  });

  it('aborts when an allowed column changes together with an immutable one', () => {
    seeded();
    expect(() =>
      exec(
        "UPDATE proposal_versions SET status = 'superseded', price_amount = '1' WHERE id = 'v1'",
      ),
    ).toThrow(/proposal_versions/);
  });

  it.each(['superseded', 'expired', 'rejected'])(
    'allows current -> %s with status_changed_at',
    (to) => {
      seeded();
      exec(
        'UPDATE proposal_versions SET status = ?, status_changed_at = ? WHERE id = ?',
        to,
        NOW + 5,
        'v1',
      );
      expect(
        one("SELECT status, status_changed_at FROM proposal_versions WHERE id = 'v1'"),
      ).toEqual({
        status: to,
        status_changed_at: NOW + 5,
      });
    },
  );

  it.each(['superseded', 'expired', 'rejected'])('aborts %s -> current', (from) => {
    seeded();
    exec("UPDATE proposal_versions SET status = ? WHERE id = 'v1'", from);
    expect(() => exec("UPDATE proposal_versions SET status = 'current' WHERE id = 'v1'")).toThrow(
      /proposal_versions/,
    );
  });

  it('aborts superseded -> expired and expired -> superseded', () => {
    seeded();
    exec("UPDATE proposal_versions SET status = 'superseded' WHERE id = 'v1'");
    expect(() => exec("UPDATE proposal_versions SET status = 'expired' WHERE id = 'v1'")).toThrow(
      /proposal_versions/,
    );
  });

  it.each(['superseded', 'expired'])(
    'aborts rejected -> %s (a rejected version is dead, D12)',
    (to) => {
      seeded();
      exec("UPDATE proposal_versions SET status = 'rejected' WHERE id = 'v1'");
      expect(() => exec('UPDATE proposal_versions SET status = ? WHERE id = ?', to, 'v1')).toThrow(
        /proposal_versions/,
      );
    },
  );

  it('aborts changing status_changed_at of a version that is no longer current', () => {
    seeded();
    exec(
      "UPDATE proposal_versions SET status = 'superseded', status_changed_at = 1 WHERE id = 'v1'",
    );
    expect(() =>
      exec("UPDATE proposal_versions SET status_changed_at = 2 WHERE id = 'v1'"),
    ).toThrow(/proposal_versions/);
  });

  it('refuses a status outside the enum', () => {
    seeded();
    expect(() => exec("UPDATE proposal_versions SET status = 'bogus' WHERE id = 'v1'")).toThrow();
  });
});

describe('[foundation] migration 0002 keeps the history of an older database (D12)', () => {
  it('rebuilds proposal_versions with its rows, children, indexes and triggers, and allows rejected', () => {
    // A database at 0001: the first two migrations only, as a deployed pilot would have it.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), 'mm-schema-'));
    const old = join(dir, 'migrations-0001');
    mkdirSync(join(old, 'meta'), { recursive: true });
    for (const f of ['0000_init.sql', '0001_history_guards.sql']) {
      copyFileSync(join(MIGRATIONS_FOLDER, f), join(old, f));
    }
    const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.slice(0, 2);
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal));
    db = openDatabase(join(dir, 'schema.db'));
    migrate(db, { communityId: COMMUNITY, communityName: 'Test Guild', migrationsFolder: old });

    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred, { status: 'superseded' });
    version('v2', w.negotiation, 2, w.seller, w.sellerCred);
    insert('endorsements', {
      id: 'e1',
      negotiation_id: w.negotiation,
      version_id: 'v2',
      version_no: 2,
      member_id: w.buyer,
      credential_id: w.buyerCred,
      created_at: NOW,
    });
    insert('decisions', {
      id: 'd1',
      negotiation_id: w.negotiation,
      version_id: 'v2',
      version_no: 2,
      member_id: w.buyer,
      kind: 'approve',
      reported_by_credential_id: w.buyerCred,
      via: 'agent_report',
      created_at: NOW,
    });
    expect(() =>
      exec("UPDATE proposal_versions SET status = 'rejected' WHERE id = 'v2'"),
    ).toThrow();

    // Upgrade with the package's migrations: only 0002 is pending.
    migrate(db, { communityId: COMMUNITY, communityName: 'Test Guild' });

    expect(count('proposal_versions')).toBe(2);
    expect(count('endorsements')).toBe(1);
    expect(count('decisions')).toBe(1);
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const objects = db.$client
      .prepare(
        "SELECT name FROM sqlite_master WHERE tbl_name = 'proposal_versions' AND type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((r) => (r as { name: string }).name);
    expect(objects).toEqual([
      'proposal_versions_immutable_terms',
      'proposal_versions_negotiation_version_uq',
      'proposal_versions_no_delete',
      'proposal_versions_one_current_uq',
      'proposal_versions_status_transition',
    ]);
    // Foreign keys from the children still hold, and the guards still apply.
    expect(() => exec("UPDATE endorsements SET version_id = 'missing' WHERE id = 'e1'")).toThrow(
      /FOREIGN KEY/,
    );
    expect(() => exec("DELETE FROM proposal_versions WHERE id = 'v1'")).toThrow(/never deleted/);
    expect(() =>
      version('v2b', w.negotiation, 3, w.buyer, w.buyerCred, { status: 'current' }),
    ).toThrow(/UNIQUE/);
    exec(
      "UPDATE proposal_versions SET status = 'rejected', status_changed_at = ? WHERE id = 'v2'",
      NOW,
    );
    expect(() => exec("UPDATE proposal_versions SET status = 'current' WHERE id = 'v2'")).toThrow(
      /proposal_versions/,
    );
  });
});

describe('[foundation] append-only audit and deals (constitution V)', () => {
  function audit(id = 'a1') {
    insert('audit_entries', {
      id,
      at: NOW,
      actor_kind: 'system',
      action: 'test.entry',
      subject_kind: 'negotiation',
      subject_id: 'neg-1',
      visibility: 'participants',
      detail: '{}',
    });
  }

  function deal(w: ReturnType<typeof world>) {
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    insert('deals', {
      id: 'deal-1',
      negotiation_id: w.negotiation,
      listing_id: w.listing,
      version_id: 'v1',
      version_no: 1,
      seller_member_id: w.seller,
      buyer_member_id: w.buyer,
      seller_handle: 'seller',
      buyer_handle: 'buyer',
      price_amount: '10',
      currency: 'USD',
      quantity: 1,
      terms_canonical: '{"price":"10"}',
      terms_hash: 'abc',
      seller_decided_at: NOW,
      buyer_decided_at: NOW,
      approved_at: NOW,
      created_at: NOW,
    });
  }

  it('aborts UPDATE and DELETE on audit_entries, and keeps the row', () => {
    audit();
    expect(() => exec("UPDATE audit_entries SET action = 'x' WHERE id = 'a1'")).toThrow(
      /append-only/,
    );
    expect(() => exec("DELETE FROM audit_entries WHERE id = 'a1'")).toThrow(/append-only/);
    expect(() => exec('DELETE FROM audit_entries')).toThrow(/append-only/);
    expect(count('audit_entries')).toBe(1);
    expect(one<{ action: string }>('SELECT action FROM audit_entries').action).toBe('test.entry');
  });

  it('allows INSERT on audit_entries', () => {
    audit('a1');
    audit('a2');
    expect(count('audit_entries')).toBe(2);
  });

  it('aborts UPDATE and DELETE on deals, and keeps the row', () => {
    deal(world());
    expect(() => exec("UPDATE deals SET price_amount = '1' WHERE id = 'deal-1'")).toThrow(
      /append-only/,
    );
    expect(() => exec("DELETE FROM deals WHERE id = 'deal-1'")).toThrow(/append-only/);
    expect(count('deals')).toBe(1);
    expect(one<{ price_amount: string }>('SELECT price_amount FROM deals').price_amount).toBe('10');
  });

  it('allows one deal per negotiation only', () => {
    const w = world();
    deal(w);
    expect(() =>
      insert('deals', {
        id: 'deal-2',
        negotiation_id: w.negotiation,
        listing_id: w.listing,
        version_id: 'v1',
        version_no: 1,
        seller_member_id: w.seller,
        buyer_member_id: w.buyer,
        seller_handle: 'seller',
        buyer_handle: 'buyer',
        price_amount: '10',
        currency: 'USD',
        terms_canonical: '{}',
        terms_hash: 'abc',
        seller_decided_at: NOW,
        buyer_decided_at: NOW,
        approved_at: NOW,
        created_at: NOW,
      }),
    ).toThrow(/UNIQUE/);
  });
});

describe('[foundation] proposal version uniqueness (FR-019)', () => {
  it('refuses a second current version for one negotiation', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    expect(() => version('v2', w.negotiation, 2, w.seller, w.sellerCred)).toThrow(/UNIQUE/);
  });

  it('allows a new current version once the previous one is superseded', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    exec("UPDATE proposal_versions SET status = 'superseded' WHERE id = 'v1'");
    version('v2', w.negotiation, 2, w.seller, w.sellerCred);
    expect(count('proposal_versions')).toBe(2);
  });

  it('refuses a duplicate (negotiation_id, version_no)', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred, { status: 'superseded' });
    expect(() =>
      version('v1b', w.negotiation, 1, w.seller, w.sellerCred, { status: 'superseded' }),
    ).toThrow(/UNIQUE/);
  });

  it('allows the same version_no in another negotiation', () => {
    const w = world();
    const other = negotiation('neg-2', w.listing, w.seller, member('third'));
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    version('v1x', other, 1, w.buyer, w.buyerCred);
    expect(count('proposal_versions')).toBe(2);
  });

  it('refuses version_no below 1 and quantity below 1', () => {
    const w = world();
    expect(() => version('v0', w.negotiation, 0, w.buyer, w.buyerCred)).toThrow(/CHECK/);
    expect(() => version('vq', w.negotiation, 1, w.buyer, w.buyerCred, { quantity: 0 })).toThrow(
      /CHECK/,
    );
  });
});

describe('[foundation] one active negotiation per listing and counterparty (FR-016)', () => {
  it('refuses a second non-terminal negotiation for the same pair', () => {
    const w = world();
    expect(() => negotiation('neg-dup', w.listing, w.seller, w.buyer)).toThrow(/UNIQUE/);
  });

  it.each(['approved', 'no_deal', 'expired', 'closed'])(
    'allows a new negotiation once the first is %s',
    (status) => {
      const w = world();
      exec('UPDATE negotiations SET status = ? WHERE id = ?', status, w.negotiation);
      negotiation('neg-2', w.listing, w.seller, w.buyer);
      expect(count('negotiations')).toBe(2);
    },
  );

  it('allows another counterparty on the same listing, and the same counterparty on another listing', () => {
    const w = world();
    negotiation('neg-b', w.listing, w.seller, member('third'));
    const l2 = listing('listing-2', w.seller, w.sellerCred);
    negotiation('neg-c', l2, w.seller, w.buyer);
    expect(count('negotiations')).toBe(3);
  });

  it('refuses a negotiation with oneself', () => {
    const w = world();
    exec("UPDATE negotiations SET status = 'closed'");
    expect(() => negotiation('neg-self', w.listing, w.seller, w.seller)).toThrow(/CHECK/);
  });
});

describe('[foundation] member uniqueness (FR-003)', () => {
  it('refuses a duplicate handle', () => {
    member('m1', { handle: 'taken' });
    expect(() => member('m2', { handle: 'taken' })).toThrow(/UNIQUE/);
  });

  it('allows many members without a handle while pending', () => {
    member('p1', { handle: null, status: 'pending_handle' });
    member('p2', { handle: null, status: 'pending_handle' });
    expect(count('members')).toBe(2);
  });

  it('refuses a null handle on an active member', () => {
    expect(() => member('m1', { handle: null })).toThrow(/CHECK/);
  });

  it('refuses a duplicate Portal subject within one issuer', () => {
    const portal = { portal_issuer: 'portal.example', portal_subject: 'user:13' };
    member('m1', { handle: 'one', ...portal });
    expect(() => member('m2', { handle: 'two', ...portal })).toThrow(/UNIQUE/);
    member('m3', { handle: 'three', portal_issuer: 'other.example', portal_subject: 'user:13' });
  });

  it('refuses a duplicate email, ignoring case', () => {
    member('m1', { handle: 'one', email: 'Ada@Example.org' });
    expect(() => member('m2', { handle: 'two', email: 'ada@example.ORG' })).toThrow(/UNIQUE/);
  });

  it('allows many members without an email', () => {
    member('m1', { handle: 'one' });
    member('m2', { handle: 'two' });
    expect(count('members')).toBe(2);
  });

  it('refuses a contact longer than 200 characters', () => {
    expect(() => member('m1', { contact_after_deal: 'x'.repeat(201) })).toThrow(/CHECK/);
    member('m2', { handle: 'two', contact_after_deal: 'x'.repeat(200) });
  });

  it('refuses a duplicate credential token hash', () => {
    const m = member('m1');
    credential('c1', m, { token_hash: 'same' });
    expect(() => credential('c2', m, { token_hash: 'same' })).toThrow(/UNIQUE/);
  });
});

describe('[foundation] endorsement and decision uniqueness', () => {
  it('refuses a second uncleared endorsement by one member on one version, allows after clearing', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    const endorse = (id: string) =>
      insert('endorsements', {
        id,
        negotiation_id: w.negotiation,
        version_id: 'v1',
        version_no: 1,
        member_id: w.seller,
        credential_id: w.sellerCred,
        created_at: NOW,
      });
    endorse('e1');
    expect(() => endorse('e2')).toThrow(/UNIQUE/);
    exec("UPDATE endorsements SET cleared_at = ? WHERE id = 'e1'", NOW + 1);
    endorse('e3');
    expect(count('endorsements')).toBe(2);
  });

  it('refuses a second uncleared approve by one member on one version', () => {
    const w = world();
    version('v1', w.negotiation, 1, w.buyer, w.buyerCred);
    const decide = (id: string, kind: string) =>
      insert('decisions', {
        id,
        negotiation_id: w.negotiation,
        version_id: 'v1',
        version_no: 1,
        member_id: w.seller,
        kind,
        reported_by_credential_id: w.sellerCred,
        via: 'agent_report',
        created_at: NOW,
      });
    decide('d1', 'approve');
    expect(() => decide('d2', 'approve')).toThrow(/UNIQUE/);
    decide('d3', 'reject');
    expect(count('decisions')).toBe(2);
  });

  it('requires a version for approve and reject but not for guidance_answer', () => {
    const w = world();
    const base = {
      negotiation_id: w.negotiation,
      member_id: w.seller,
      reported_by_credential_id: w.sellerCred,
      via: 'web_direct',
      created_at: NOW,
    };
    expect(() => insert('decisions', { id: 'd1', kind: 'approve', ...base })).toThrow(/CHECK/);
    insert('decisions', { id: 'd2', kind: 'guidance_answer', answer: 'yes', ...base });
    expect(count('decisions')).toBe(1);
  });
});

describe('[foundation] CHECK constraints', () => {
  it('refuses invalid enum values', () => {
    const w = world();
    expect(() => member('bad1', { status: 'bogus' })).toThrow(/CHECK/);
    expect(() => member('bad2', { role: 'root' })).toThrow(/CHECK/);
    expect(() => member('bad3', { admission_source: 'web' })).toThrow(/CHECK/);
    expect(() => credential('bad4', w.seller, { kind: 'cookie' })).toThrow(/CHECK/);
    expect(() => listing('bad5', w.seller, w.sellerCred, { side: 'swap' })).toThrow(/CHECK/);
    expect(() => listing('bad6', w.seller, w.sellerCred, { kind: 'idea' })).toThrow(/CHECK/);
    expect(() => listing('bad7', w.seller, w.sellerCred, { status: 'gone' })).toThrow(/CHECK/);
    exec("UPDATE negotiations SET status = 'closed'");
    expect(() => negotiation('bad8', w.listing, w.seller, w.buyer, { status: 'done' })).toThrow(
      /CHECK/,
    );
    expect(() =>
      negotiation('bad9', w.listing, w.seller, w.buyer, { outcome_reason: 'because' }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('inbox_events', {
        id: 'bad10',
        member_id: w.seller,
        seq: 1,
        kind: 'deal.invented',
        payload: '{}',
        created_at: NOW,
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('inbox_events', {
        id: 'bad11',
        member_id: w.seller,
        seq: 1,
        kind: 'proposal.created',
        action: 'panic',
        payload: '{}',
        created_at: NOW,
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('audit_entries', {
        id: 'bad12',
        at: NOW,
        actor_kind: 'robot',
        action: 'x',
        subject_kind: 'x',
        subject_id: 'x',
        visibility: 'participants',
        detail: '{}',
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('audit_entries', {
        id: 'bad13',
        at: NOW,
        actor_kind: 'system',
        action: 'x',
        subject_kind: 'x',
        subject_id: 'x',
        visibility: 'everyone',
        detail: '{}',
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('magic_link_tokens', {
        token_hash: 'h',
        member_id: w.seller,
        purpose: 'login',
        expires_at: NOW,
        created_at: NOW,
      }),
    ).toThrow(/CHECK/);
    expect(count('members')).toBe(2);
  });

  it('refuses invalid JSON in every JSON column', () => {
    const w = world();
    expect(() => credential('bad1', w.seller, { scopes: 'not json' })).toThrow(/CHECK/);
    expect(() => listing('bad2', w.seller, w.sellerCred, { tags: '[oops' })).toThrow(/CHECK/);
    expect(() =>
      insert('private_policies', {
        id: 'bad3',
        listing_id: w.listing,
        member_id: w.seller,
        hard_limits: '{max_amount: 5}',
        created_at: NOW,
        updated_at: NOW,
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('inbox_events', {
        id: 'bad4',
        member_id: w.seller,
        seq: 1,
        kind: 'proposal.created',
        payload: 'not json',
        created_at: NOW,
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('audit_entries', {
        id: 'bad5',
        at: NOW,
        actor_kind: 'system',
        action: 'x',
        subject_kind: 'x',
        subject_id: 'x',
        visibility: 'admin',
        detail: 'not json',
      }),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('audit_entries', {
        id: 'bad6',
        at: NOW,
        actor_kind: 'system',
        action: 'x',
        subject_kind: 'x',
        subject_id: 'x',
        visibility: 'admin',
        detail: '{}',
        untrusted: 'not json',
      }),
    ).toThrow(/CHECK/);
  });

  it('refuses a listing price without a currency, a negative availability and a non-https link', () => {
    const w = world();
    expect(() => listing('bad1', w.seller, w.sellerCred, { price_amount: '5' })).toThrow(/CHECK/);
    listing('ok1', w.seller, w.sellerCred, { price_amount: '5', currency: 'USD' });
    expect(() => listing('bad2', w.seller, w.sellerCred, { availability_remaining: -1 })).toThrow(
      /CHECK/,
    );
    expect(() =>
      listing('bad3', w.seller, w.sellerCred, { link_url: 'http://example.org' }),
    ).toThrow(/CHECK/);
    listing('ok2', w.seller, w.sellerCred, { link_url: 'https://example.org' });
  });

  it('refuses a duplicate inbox sequence per member', () => {
    const w = world();
    const event = (id: string, memberId: string, seq: number) =>
      insert('inbox_events', {
        id,
        member_id: memberId,
        seq,
        kind: 'message.posted',
        payload: '{"service":{}}',
        created_at: NOW,
      });
    event('i1', w.seller, 1);
    expect(() => event('i2', w.seller, 1)).toThrow(/UNIQUE/);
    event('i3', w.buyer, 1);
    event('i4', w.seller, 2);
    expect(count('inbox_events')).toBe(3);
  });

  it('refuses a second private policy for one (listing, member)', () => {
    const w = world();
    const policy = (id: string) =>
      insert('private_policies', {
        id,
        listing_id: w.listing,
        member_id: w.seller,
        hard_limits: '{"max_amount":"5"}',
        created_at: NOW,
        updated_at: NOW,
      });
    policy('p1');
    expect(() => policy('p2')).toThrow(/UNIQUE/);
  });
});
