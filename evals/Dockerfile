# Test-only image (never shipped as a real orbital release artifact) — runs the in-cluster
# model-endpoint stub servers used by the Phase 4 kind exit gate.

# --- deps: install once, cached until manifests/lockfile change ---------------------------
# node v22.23.3 / alpine 3.24.2; bump via Dependabot (.github/dependabot.yml)
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS deps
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

# --- build: full source, compile, then produce a prod-only deployable subtree ---------------
FROM deps AS build
COPY . .
RUN pnpm --filter evals... run build
RUN pnpm deploy --filter evals --prod --legacy /out/evals

# --- runtime: only the built dist/ output + production node_modules, no dev toolchain -------
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402
WORKDIR /repo
# node:22-alpine already ships a non-root "node" user (uid/gid 1000) for exactly this purpose;
# the numeric USER below equals it so kubelet can verify runAsNonRoot.
COPY --from=build /out/evals/dist evals/dist
COPY --from=build /out/evals/node_modules evals/node_modules
COPY --from=build /out/evals/package.json evals/package.json
ENV NODE_ENV=production
# Non-privileged default (see evals/src/stub-servers/resolve-port.ts) — matches the non-root
# USER below, which cannot bind ports <1024.
EXPOSE 8080
USER 1000:1000
CMD ["node", "evals/dist/stub-servers/serve.js"]
