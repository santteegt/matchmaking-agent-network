import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../support/app.js';
import { agentTokenIn, createAgentToken, signedIn } from '../support/identity.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';

/** "Brief your agent" on the agents page (feature 002 US3, T233). */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const PROMPT = '/app/agents/prompt';
const HTMX = { headers: { 'HX-Request': 'true' } };

const credentialId = (app: TestApp, handle: string, label: string): string =>
  app.row<{ id: string }>(
    `SELECT id FROM credentials WHERE kind = 'agent' AND label = ? AND member_id = (SELECT id FROM members WHERE handle = ?)`,
    label,
    handle,
  )?.id as string;

/** The prompt text inside the textarea of a page or section. */
function promptText(html: string): string {
  const m = /<textarea[^>]*id="agent-prompt-text"[^>]*>([\s\S]*?)<\/textarea>/.exec(html);
  return (m?.[1] ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

describe('[WEBUX US3] brief your agent', () => {
  it('opens on step 1: credential and role cards, no prompt until a role is chosen', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const page = await b.get(WEB_IDENTITY.agents);
    expect(page.status).toBe(200);
    expect(page.text).toContain('id="agent-prompt"');
    expect(page.text).toContain('Brief your agent');
    expect(page.text).toContain('data-step="1"');
    expect(page.text).toContain('hx-get="/app/agents/prompt"');
    expect(page.text).toContain('hx-target="#agent-prompt"');
    expect(page.text).toContain('id="prompt-credential"');
    for (const role of ['seller', 'buyer', 'delegate', 'watcher']) {
      expect(page.text, role).toMatch(
        new RegExp(`<label class="choice-card" for="prompt-role-${role}">`),
      );
      expect(page.text, role).toMatch(
        new RegExp(
          `<input class="visually-hidden" type="radio" id="prompt-role-${role}" name="role" value="${role}"/?>`,
        ),
      );
    }
    expect(page.text).not.toMatch(/name="role" value="[a-z]+" checked/);
    expect(page.text).not.toContain('id="agent-prompt-text"');
    expect(page.text).toContain('Choose a role to see the prompt.');
    expect(page.text).toContain('id="create-credential"');
    expect(page.text).toContain('href="/app/profile"');
    expect(page.text).not.toContain('name="contact"');
    expect(page.text).not.toContain('/app/agents/contact');
    expect(page.text).not.toMatch(/\son[a-z]+=/i);
    expect(page.text).not.toContain('style=');
    // Without a role the section answers step 1 again, not an error.
    const none = await b.get(PROMPT, HTMX);
    expect(none.status).toBe(200);
    expect(none.text).toContain('data-step="1"');
    expect(none.text).not.toContain('data-error-code');
  });

  it('shows step 2 with the prompt of each role for a credential, with the skill URL and no token', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const { token } = await createAgentToken(b, { label: 'claude-code' });
    expect(token).toBeDefined();
    const id = credentialId(t, 'moonfox', 'claude-code');
    for (const role of ['seller', 'buyer', 'delegate', 'watcher']) {
      const res = await b.get(`${PROMPT}?credential=${id}&role=${role}`, HTMX);
      expect(res.status, role).toBe(200);
      expect(res.text, role).toContain('id="agent-prompt"');
      expect(res.text, role).toContain('data-step="2"');
      expect(res.text, role).not.toContain('<html'); // the section only
      expect(res.text, role).toMatch(new RegExp(`value="${role}" checked`));
      expect(res.text, role).toContain('data-copy-target="agent-prompt-text"');
      const text = promptText(res.text);
      expect(text, role).toContain(`${t.origin}/v1/skill.md`);
      expect(text, role).toContain('@moonfox');
      expect(text, role).toContain(`Your role: ${role}`);
      expect(text, role).toContain('<paste the mmk_ token your owner gave you>');
      expect(text, role).not.toContain('Idempotency-Key');
      expect(text, role).not.toContain('GET /v1/home');
      expect(agentTokenIn(res.text), role).toBeUndefined();
      expect(res.text, role).not.toContain(token as string);
      expect(res.text, role).toContain(`value="${id}" selected`);
    }
    // Without htmx the full page comes back.
    const full = await b.get(`${PROMPT}?credential=${id}&role=buyer`);
    expect(full.status).toBe(200);
    expect(full.text).toContain('<html');
    expect(promptText(full.text)).toContain('Your role: buyer');
  });

  it("tells the member, not the agent, how the credential's scopes fit the role", async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    await createAgentToken(b, { label: 'readonly', scopes: ['read'] });
    const id = credentialId(t, 'moonfox', 'readonly');

    const seller = await b.get(`${PROMPT}?credential=${id}&role=seller`, HTMX);
    expect(seller.text).toContain('data-fit="missing"');
    expect(seller.text).toContain('lacks listings:write, negotiate, which a seller needs');
    expect(seller.text).toContain('data-fit="no-decide"');
    expect(promptText(seller.text)).not.toContain('listings:write');

    const watcher = await b.get(`${PROMPT}?credential=${id}&role=watcher`, HTMX);
    expect(watcher.text).not.toContain('data-fit=');

    const any = await b.get(`${PROMPT}?role=seller`, HTMX);
    expect(any.text).not.toContain('data-fit="missing"');
    expect(any.text).toContain('data-fit="decide"');
    const anyWatcher = await b.get(`${PROMPT}?role=watcher`, HTMX);
    expect(anyWatcher.text).toContain('data-fit="unused"');
  });

  it("refuses a credential that is not the caller's own active credential with 404", async () => {
    t = await createTestApp();
    const mine = await signedIn(t, { handle: 'moonfox' });
    const other = await signedIn(t, { handle: 'quietoak' });
    await createAgentToken(mine, { label: 'mine' });
    await createAgentToken(other, { label: 'theirs' });
    const foreign = credentialId(t, 'quietoak', 'theirs');
    const own = credentialId(t, 'moonfox', 'mine');

    const res = await mine.get(`${PROMPT}?credential=${foreign}&role=seller`, HTMX);
    expect(res.status).toBe(404);
    expect(res.text).toContain('data-error-code="not_found"');
    expect(res.text).not.toContain('theirs');
    expect((await mine.get(`${PROMPT}?credential=nope&role=seller`)).status).toBe(404);

    // A revoked credential is gone from the picker and answers 404.
    expect((await mine.get(`${PROMPT}?credential=${own}&role=seller`)).status).toBe(200);
    const revoked = await mine.submit(WEB_IDENTITY.revokeCredential(own), {});
    expect(revoked.status).toBe(200);
    const after = await mine.get(`${PROMPT}?credential=${own}&role=seller`, HTMX);
    expect(after.status).toBe(404);
    const page = await mine.get(WEB_IDENTITY.agents);
    expect(page.text).toContain('data-status="revoked"');
    const select = /<select id="prompt-credential"[\s\S]*?<\/select>/.exec(page.text)?.[0] ?? '';
    expect(select).not.toContain(`value="${own}"`);
  });

  it('answers an invalid role with 422 and an inline error, and shows no prompt', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const res = await b.get(`${PROMPT}?role=admin`, HTMX);
    expect(res.status).toBe(422);
    expect(res.text).toContain('id="agent-prompt"');
    expect(res.text).toContain('data-error-code="validation_failed"');
    expect(res.text).not.toContain('id="agent-prompt-text"');
    expect(res.text).toContain('data-step="1"');
  });

  it('requires a signed-in member and writes nothing', async () => {
    t = await createTestApp();
    const guest = await new WebBrowser(t).get(`${PROMPT}?role=seller`);
    expect(guest.path).toBe('/');
    const b = await signedIn(t, { handle: 'moonfox' });
    const audits = t.count('audit_entries');
    const keys = t.count('idempotency_records');
    await b.get(`${PROMPT}?role=seller`, HTMX);
    expect(t.count('audit_entries')).toBe(audits);
    expect(t.count('idempotency_records')).toBe(keys);
  });

  it('keeps the token block after creating a credential and starts the brief on that credential', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const { res, token } = await createAgentToken(b, { label: 'hermes' });
    expect(res.status).toBe(201);
    expect(res.text).toContain('data-new-token');
    expect(res.text).toContain('data-copy-target="new-token"');
    expect(res.text).toContain('id="agent-prompt"');
    const id = credentialId(t, 'moonfox', 'hermes');
    expect(res.text).toContain(`value="${id}" selected`);
    expect(res.text).toContain('data-step="1"');
    expect(res.text).not.toContain('id="agent-prompt-text"');
    const brief = await b.get(`${PROMPT}?credential=${id}&role=delegate`, HTMX);
    expect(promptText(brief.text)).not.toContain(token as string);
    expect(promptText(brief.text)).not.toMatch(/mmk_[A-Za-z0-9_-]{20,}/);
  });
});
