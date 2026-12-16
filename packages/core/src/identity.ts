/**
 * Single entry point of user story 2 (tasks T068 to T074): the identity ports' types are exported
 * from `./ports/identity.js` and `./ports/mailer.js`; the registry file `index.ts` adds
 * `export * from './identity.js'` once wired.
 */
export * from './ports/identity.js';
export * from './ports/mailer.js';
export * from './rules/handle.js';
export * from './usecases/support/adminBootstrap.js';
export * from './usecases/identityShared.js';
export * from './usecases/invites.js';
export * from './usecases/redeemInvite.js';
export * from './usecases/createFirstAdmin.js';
export * from './usecases/portalLaunch.js';
export * from './usecases/magicLink.js';
export * from './usecases/handle.js';
export * from './usecases/credentials.js';
export * from './usecases/signOut.js';
export * from './usecases/contact.js';
export * from './usecases/me.js';
