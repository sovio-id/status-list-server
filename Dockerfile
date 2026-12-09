FROM oven/bun:1.4.5-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json ./apps/server/
COPY packages/db/package.json ./packages/db/
COPY packages/env/package.json ./packages/env/
COPY packages/config/package.json ./packages/config/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build
# The bundle is self-contained except libsql's native binding, which libsql
# loads at runtime with require(`@libsql/${target}`). Keep the linux builds.
RUN mkdir -p /out/node_modules/@libsql && \
    cp -RL node_modules/.bun/@libsql+linux-*/node_modules/@libsql/linux-* /out/node_modules/@libsql/

FROM oven/bun:1.4.5-alpine AS runner
WORKDIR /app
COPY --from=build /app/apps/server/dist ./dist
COPY --from=build /app/packages/db/src/migrations ./dist/migrations
COPY --from=build /out/node_modules ./node_modules

EXPOSE 3000
CMD ["bun", "run", "dist/index.mjs"]