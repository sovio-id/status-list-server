FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json ./apps/server/
COPY packages/db/package.json ./packages/db/
COPY packages/env/package.json ./packages/env/
COPY packages/config/package.json ./packages/config/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.4-alpine AS runner
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/bun.lock ./bun.lock
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/packages/db/package.json ./packages/db/package.json
COPY --from=build /app/packages/env/package.json ./packages/env/package.json
COPY --from=build /app/packages/config/package.json ./packages/config/package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=build /app/packages/env/node_modules ./packages/env/node_modules
RUN mkdir -p /app/node_modules/@libsql && \
    ln -s /app/node_modules/.bun/@libsql+linux-x64-musl@0.5.22/node_modules/@libsql/linux-x64-musl /app/node_modules/@libsql/linux-x64-musl && \
    ln -s /app/node_modules/.bun/@libsql+linux-x64-gnu@0.5.22/node_modules/@libsql/linux-x64-gnu /app/node_modules/@libsql/linux-x64-gnu
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/packages/db/src/migrations ./apps/server/dist/migrations

EXPOSE 3000
CMD ["bun", "run", "apps/server/dist/index.mjs"]
