import type { Hono } from 'hono';
import { isDomainError, listNegotiations, searchListings } from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { htmlResponse } from './actions.js';
import { AboutPage } from './pages/about.js';
import { AppHome } from './pages/app.js';
import { GuestLanding } from './pages/guest.js';
import { loadSession } from './session.js';

/** The guest landing at `{BASE_PATH}/` and the signed-in shell at `{BASE_PATH}/app` (tasks T079). */
export function registerShell(web: Hono<AppEnv>): void {
  web.get('/', async (c) => {
    const { config } = c.get('deps');
    const session = await loadSession(c);
    // `?launch=failed` always shows the guest page, so a failed launch is explained.
    if (session && c.req.query('launch') === undefined) {
      return c.redirect(`${config.basePath}/app`, 303);
    }
    return htmlResponse(
      c,
      <GuestLanding
        basePath={config.basePath}
        communityName={config.communityName}
        publicOrigin={config.publicOrigin}
        launchFailed={c.req.query('launch') === 'failed'}
      />,
      { framable: true },
    );
  });

  web.get('/about', async (c) => {
    const { config } = c.get('deps');
    const session = await loadSession(c);
    const page = (
      <AboutPage
        basePath={config.basePath}
        communityName={config.communityName}
        member={
          session
            ? { handle: session.member.handle, role: session.member.role, csrf: session.csrf }
            : null
        }
      />
    );
    return htmlResponse(c, page, session ? {} : { framable: true });
  });

  web.get('/app', async (c) => {
    const { config } = c.get('deps');
    const session = await loadSession(c);
    if (!session) return c.redirect(`${config.basePath}/`, 303);
    if (session.member.status === 'pending_handle') {
      return c.redirect(`${config.basePath}/app/handle`, 303);
    }
    const { clock, repository } = c.get('deps');
    const now = clock.now();
    // One read transaction, reads only: the dashboard never rotates the check-in times.
    const { negotiations, activeListings } = repository.transactions.read((uow) => {
      const negotiations = listNegotiations(uow, session.actor, {}, now).items;
      let activeListings = 0;
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const found = searchListings(uow, session.actor, {
          mine: true,
          limit: 50,
          ...(cursor ? { cursor } : {}),
        });
        if (isDomainError(found)) break;
        activeListings += found.items.filter((l) => l.status === 'active').length;
        if (!found.next_cursor) break;
        cursor = found.next_cursor;
      }
      return { negotiations, activeListings };
    });
    return htmlResponse(
      c,
      <AppHome
        basePath={config.basePath}
        member={{ handle: session.member.handle, role: session.member.role, csrf: session.csrf }}
        negotiations={negotiations}
        activeListings={activeListings}
        now={now}
      />,
    );
  });
}
