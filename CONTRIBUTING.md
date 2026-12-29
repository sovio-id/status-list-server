# Contributing

Thank you for helping. This document covers how to set up, what a good change looks like, and the sign-off every commit needs.

## Set up

Follow [Getting Started](README.md#getting-started) in the README: install [Bun](https://bun.sh), run `bun install`, and copy `apps/server/.env.example` to `apps/server/.env`. The default database is a local SQLite file, so nothing else is needed.

Before you open a pull request, run what CI should run:

```bash
bun install --frozen-lockfile
bun run style:check
bun run check-types
bun run build
bun run --filter server test
```

The tests use SQLite. CI runs them on PostgreSQL also. To do the same on your machine (the tests delete all rows, so the database name must contain `test`):

```bash
docker run -d --name status-list-test-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=status_list_test postgres:18-alpine
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/status_list_test bun run --filter server test
```

## Making a change

1. Open an issue first for anything bigger than a small fix, so we can agree on the approach.
2. Branch from `main` and open the pull request against `main`.
3. Keep a pull request to one change. Add or update tests for behaviour you change.
4. A change to the database schema must be made in both `sqlite.ts` and `postgres.ts` in `packages/db/src/schema`, and needs generated migrations (`bun run db:generate` creates both). Migrations run automatically on start, so they must work on a database that already has data.
5. Update `README.md` when you change configuration or the API.

Commit messages follow Conventional Commits (`fix(db): ...`, `feat(api): ...`, `docs: ...`, `ci: ...`). Explain why in the body, not only what. Pull request titles become release notes, so write them for the reader (see [RELEASING.md](RELEASING.md)).

## Sign off your commits (Developer Certificate of Origin)

Every commit must carry a `Signed-off-by` line, which says you wrote the change or have the right to submit it under the project's licence ([DCO 1.1](https://developercertificate.org/)):

```bash
git commit -s -m "fix(db): ..."
```

To add it to commits you already made: `git rebase --signoff main`, then push again.

## Licence

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE.md), the same as the project.

## Conduct and security

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).
