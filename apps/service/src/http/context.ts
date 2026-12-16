import type { Logger } from 'pino';
import type { Db } from '@mm/db';
import type { Actor, Clock, Credential, Hasher, IdGenerator, Member, Repository } from '@mm/core';
import type { Config } from '../config.js';

/** The database handle returned by `@mm/db` `openDatabase`. */
export type Database = Db;

/**
 * Placeholder for the core `Mailer` port, which user story 2 declares (tasks T068, T076). Replace
 * with the port type there; nothing in the skeleton calls it.
 */
export type Mailer = object;

/** What callers of `createApp` provide. `repository` defaults to `createRepository(db, config.communityId)`. */
export interface CreateAppDeps {
  config: Config;
  db: Database;
  clock: Clock;
  ids: IdGenerator;
  hasher: Hasher;
  mailer?: Mailer;
  logger?: Logger;
  repository?: Repository;
}

/** Fully resolved dependencies handed to route modules and middleware. */
export interface AppDeps extends Omit<CreateAppDeps, 'logger' | 'repository'> {
  logger: Logger;
  repository: Repository;
}

/** Hono environment shared by every route: `c.var.*` set by the middleware below. */
export interface AppEnv {
  Variables: {
    deps: AppDeps;
    requestId: string;
    /** Set by `authenticate`. */
    actor: Actor;
    credential: Credential;
    member: Member;
  };
}
