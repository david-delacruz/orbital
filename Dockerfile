FROM node:22-alpine AS build
WORKDIR /repo
COPY . .
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @orbital/orchestrator... --filter @orbital/server... --filter @orbital/ui... run build

FROM node:22-alpine
WORKDIR /repo
COPY --from=build /repo /repo
ENV NODE_ENV=production
CMD ["node", "packages/orchestrator/dist/main.js"]
