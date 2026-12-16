import type { IdentityContext } from '../../apps/service/src/identityCore.js';
import { Client, type IdentityValues } from './actors.js';
import type { TestApp } from './app.js';
import type { Json } from './json.js';
import { launchToken } from './portal.js';
import { WebBrowser, WEB_IDENTITY, type WebResponse } from './web.js';

/** Helpers for the identity tests (user story 2). Everything goes through the public surfaces. */

/** The use-case context for calling a core use case directly (revoke an invite, ...). */
export function identityCtx(t: TestApp): IdentityContext {
  return {
    deps: { clock: t.clock, ids: t.ids, hasher: t.hasher },
    config: {
      adminPortalSubjects: t.config.adminPortalSubjects,
      adminEmails: t.config.adminEmails,
      defaultMaxCredentials: t.config.defaultMaxCredentials,
      appBaseUrl: `${t.config.publicOrigin}${t.config.basePath}`,
    },
  };
}

/** `POST /v1/admin/invites` as an admin; asserts 201 and returns the body (with the code). */
export async function issueInvite(
  admin: Client,
  over: { discord_handle?: string; expires_in_days?: number; max_credentials?: number } = {},
): Promise<Json> {
  const res = await admin.post('/v1/admin/invites', { discord_handle: 'moonfox#1234', ...over });
  if (res.status !== 201) throw new Error(`invite not issued: ${res.status} ${res.text}`);
  return res.data;
}

export interface JoinFields {
  code: string;
  handle: string;
  email: string;
}

/** Submits the join form in `browser` (a new one by default). */
export async function join(
  t: TestApp,
  fields: JoinFields,
  browser: WebBrowser = new WebBrowser(t),
): Promise<{ browser: WebBrowser; res: WebResponse }> {
  const res = await browser.submit(WEB_IDENTITY.join, { ...fields });
  return { browser, res };
}

const TOKEN = /mmk_[A-Za-z0-9_-]{43}/;

/** The agent token shown on the agents page after creating a credential, if any. */
export function agentTokenIn(html: string): string | undefined {
  return TOKEN.exec(html)?.[0];
}

/** Creates an agent credential on the agents page and returns the page response and the token. */
export async function createAgentToken(
  browser: WebBrowser,
  o: { label?: string; scopes?: string[] } = {},
): Promise<{ res: WebResponse; token: string | undefined }> {
  const res = await browser.submit(WEB_IDENTITY.createCredential, {
    label: o.label ?? 'test-agent',
    scopes: o.scopes ?? ['read', 'listings:write', 'negotiate', 'decide'],
  });
  return { res, token: agentTokenIn(res.text) };
}

/** A browser signed in through the Portal launch with the handle chosen (an active Portal member). */
export async function signedIn(
  t: TestApp,
  o: { handle: string; sub?: string; portalHandle?: string },
): Promise<WebBrowser> {
  const browser = new WebBrowser(t);
  const token = await launchToken(t, {
    sub: o.sub ?? `user:${100 + t.count('members')}`,
    ...(o.portalHandle !== undefined ? { handle: o.portalHandle } : {}),
  });
  await browser.get(`${WEB_IDENTITY.portalCallback}?token=${token}`);
  const res = await browser.submit(WEB_IDENTITY.handle, { handle: o.handle });
  if (res.path !== '/app') throw new Error(`could not choose handle: ${res.status} ${res.text}`);
  return browser;
}

/** An agent `Client` for a raw `mmk_` token, built from its credential row. */
export function clientFromToken(t: TestApp, token: string): Client {
  const row = t.row<{
    id: string;
    member_id: string;
    token_prefix: string;
    community_id: string;
  }>(
    'SELECT id, member_id, token_prefix, community_id FROM credentials WHERE token_hash = ?',
    t.hasher.sha256Hex(token),
  );
  if (!row) throw new Error('no credential for that token');
  const member = t.row<{
    handle: string;
    role: 'member' | 'admin';
    discord_handle: string | null;
    email: string | null;
    portal_subject: string | null;
    portal_user_id: string | null;
    portal_display_name: string | null;
  }>('SELECT * FROM members WHERE id = ?', row.member_id);
  if (!member) throw new Error('no member for that credential');
  const identity: IdentityValues = {
    discordHandle: member.discord_handle,
    email: member.email,
    portalSubject: member.portal_subject,
    portalUserId: member.portal_user_id,
    portalDisplayName: member.portal_display_name,
  };
  return new Client(
    t,
    'agent',
    member.handle,
    row.member_id,
    row.id,
    token,
    row.token_prefix,
    row.community_id,
    identity,
    member.role,
  );
}
