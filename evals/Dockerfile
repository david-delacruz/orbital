FROM node:22-alpine AS build
WORKDIR /repo
COPY . .
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate
RUN pnpm install --frozen-lockfile
RUN pnpm --filter evals... run build

FROM node:22-alpine
WORKDIR /repo
COPY --from=build /repo /repo
ENV NODE_ENV=production
EXPOSE 80
CMD ["node", "evals/dist/stub-servers/serve.js"]
