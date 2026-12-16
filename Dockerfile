# Agent Matchmaker: one container, one SQLite volume (task T125, research R15, constitution VI).
#
# The repository emits no `dist` (`pnpm build` only typechecks, and the workspace packages are consumed
# as TypeScript sources), so the container runs the sources with `tsx`, a production dependency of
# @mm/service; T125's `node apps/service/dist/main.js` does not exist. The pnpm `.bin/tsx` shim is a shell script, hence `--import tsx`.

# ---- build stage: toolchain for better-sqlite3, typecheck, pruned production deploy ----
FROM node:22-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
# The pnpm version comes from the `packageManager` field of package.json.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm -r typecheck
# pnpm 10 refuses `deploy` for workspace packages unless `inject-workspace-packages=true`; `--legacy`
# copies @mm/contracts, @mm/core and @mm/db (with their src/ and the SQL migrations) into
# /out/node_modules/@mm/*. /out is the service package: src/, static/, package.json, node_modules/.
RUN pnpm --filter @mm/service deploy --legacy --prod /out

# ---- runtime stage: no build tools, non-root ----
FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    DATABASE_PATH=/data/matchmaker.db \
    PORT=8787
# tsx reads jsx settings (hono/jsx) from apps/service/tsconfig.json, which extends ../../tsconfig.base.json,
# so the service keeps its place two levels below /app.
WORKDIR /app/apps/service
COPY --from=build /repo/tsconfig.base.json /app/tsconfig.base.json
COPY --from=build /out /app/apps/service
# The platform mounts the volume at /data; creating it here lets a plain `docker run` work as well.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+(process.env.BASE_PATH||'')+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Migrations run at start inside src/main.ts.
CMD ["node", "--import", "tsx", "src/main.ts"]
