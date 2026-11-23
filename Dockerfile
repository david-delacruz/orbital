# --- deps: install once, cached until manifests/lockfile change ---------------------------
# node v22.23.3 / alpine 3.24.2; bump via Dependabot (.github/dependabot.yml)
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS deps
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY packages/core/package.json packages/core/package.json
COPY packages/orbit-workloads/package.json packages/orbit-workloads/package.json
COPY packages/orbit-network/package.json packages/orbit-network/package.json
COPY packages/orbit-identity/package.json packages/orbit-identity/package.json
COPY packages/orbit-posture/package.json packages/orbit-posture/package.json
COPY packages/orchestrator/package.json packages/orchestrator/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY evals/package.json evals/package.json
RUN pnpm install --frozen-lockfile

# --- build: full source, compile, then produce a prod-only deployable subtree per package ---
FROM deps AS build
COPY . .
RUN pnpm --filter @orbital/orchestrator... --filter @orbital/server... --filter @orbital/ui... run build
RUN pnpm deploy --filter @orbital/orchestrator --prod --legacy /out/orchestrator \
 && pnpm deploy --filter @orbital/server --prod --legacy /out/server

# --- runtime: only the built dist/ output + production node_modules, no dev toolchain -------
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
WORKDIR /repo
# node:22-alpine already ships a non-root "node" user (uid/gid 1000) for exactly this purpose
# — reused here (and matched by charts/orbital/templates/deployment.yaml's fsGroup: 1000)
# instead of creating a colliding uid/gid 1000 "app" user. The numeric USER below equals that
# user's uid/gid so kubelet can verify runAsNonRoot (it cannot resolve a named user).
COPY --from=build /out/orchestrator/dist packages/orchestrator/dist
COPY --from=build /out/orchestrator/node_modules packages/orchestrator/node_modules
COPY --from=build /out/orchestrator/package.json packages/orchestrator/package.json
COPY --from=build /out/server/dist packages/server/dist
COPY --from=build /out/server/node_modules packages/server/node_modules
COPY --from=build /out/server/package.json packages/server/package.json
COPY --from=build /repo/packages/ui/dist packages/ui/dist
# The license travels with the image (ADR 0018).
COPY LICENSE NOTICE ./
ENV NODE_ENV=production
USER 1000:1000
CMD ["node", "packages/orchestrator/dist/main.js"]
