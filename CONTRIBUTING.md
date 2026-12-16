# Contributing

Issues and pull requests are welcome. Please open an issue before a large change, so the approach can be agreed first.

This repository is published as release snapshots. An accepted pull request is ported into the development tree and ships with the next release, so it may be closed instead of merged; the changelog credits it.

## Setup

```bash
nvm use
corepack enable
pnpm install
cp .env.example .env
pnpm dev
```

## Before you open a pull request

```bash
pnpm typecheck && pnpm typecheck:tests && pnpm lint
pnpm test
pnpm test:acceptance
```

Formatting is prettier (`pnpm format`). The skill templates in `apps/service/src/skill/templates/` are ignored on purpose: their markers and JSON examples must not be reformatted.

## Where things go

| Change                        | Where                                 | Rules                                                                                         |
| ----------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| A new field or operation      | `packages/contracts` first            | Keep `docs/contracts/openapi.yaml` in step; unreadable member resources answer 404, never 403 |
| Domain logic                  | `packages/core`                       | Imports only zod and its own files; a use case returns a `DomainError` to refuse              |
| Storage                       | `packages/db`                         | A new migration with its journal and snapshot; history rows are protected by triggers         |
| HTTP, pages, jobs, CLIs       | `apps/service`                        | Every mutation goes through the core runner; pages use the same use cases as the API          |
| Member-written text on a page | the `Untrusted` component             | The only way such text reaches a page                                                         |
| Styles and client script      | `apps/service/static/`                | No inline styles or event handlers, no external hosts                                         |
| Tests                         | `tests/{unit,integration,acceptance}` | Integration tests go through the real app with the helpers in `tests/support`                 |

The rules that must never break are listed in [AGENTS.md](AGENTS.md).

## Security

Please report a vulnerability privately through the repository's security advisories, not in a public issue.

## Licence

Contributions are accepted under the [MIT licence](LICENSE).
