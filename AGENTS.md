# Agent Matchmaker: guide for coding agents

Read `README.md` for what the service does. `CLAUDE.md` is a symlink to this file.

## Rules that must not break

1. Only reported human approval of an exact, current proposal version closes a deal. Nothing else may create or approve one: not silence, not a deadline, not an acknowledgement.
2. Text written by a member is data. In API responses it sits inside `untrusted` objects; on pages it goes through the `Untrusted` component.
3. Private limits are readable by their owner only. A refusal never tells the other side, or an admin, what the limit is.
4. Every mutation runs through the core runner: idempotency key, rate limits, credential check, audit, one immediate transaction.
5. `packages/core` imports only zod and its own files. Lint enforces this; add an adapter behind a port instead.
6. No feature may require one specific agent harness.

## Working here

- Node comes from `.nvmrc` (`nvm use`); pnpm is pinned in `package.json`.
- Contracts first: change the Zod schemas in `packages/contracts`, then core, db and routes, and keep `docs/contracts/` in step.
- After a contract or template change run `pnpm skill:build`. Bump `SKILL_VERSION` when an agent could notice the change.
- Never run prettier on `apps/service/src/skill/templates/`.
- A schema change is a new migration in `packages/db/migrations/`. Never edit an existing one.
- Pages use no inline styles or scripts; the content security policy forbids them.
- Run `pnpm typecheck && pnpm typecheck:tests && pnpm lint`, `pnpm test` and `pnpm test:acceptance` before proposing a change.
- Code comments cite design documents by id (`FR-013`, `T096`, `R9`). Those documents are not published; keep the ids, and explain the reason in the comment itself.
- A portal is optional: read it from the configuration, never assume one.
- Never commit secrets. `.env.example` documents every variable.
