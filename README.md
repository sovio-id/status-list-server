# status-list-server

A lightweight server for managing [Token Status List (TSL)](https://datatracker.ietf.org/doc/draft-ietf-oauth-status-list), enabling credential issuers to publish and update the revocation/suspension status of verifiable credentials.

Issuers write status lists with an API key; anyone can read them without authentication, which is how verifiers check a credential. The server stores the signed status list it is given (a Token Status List JWT, or a Bitstring Status List credential) and serves it back. It does not sign anything: signing happens in the issuer.

## Features

- **TypeScript** - For type safety and improved developer experience
- **Hono** - Lightweight, performant server framework
- **Bun** - Runtime environment
- **Drizzle** - TypeScript-first ORM
- **SQLite** - File-based database engine
- **Biome** - Linting & formatting

## Getting Started

Install the dependencies:

```bash
bun install
```

## Environment Variables

Create a `.env` file in the `apps/server` directory with the following variables:

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | SQLite database file path (e.g. `file:local.db`) |
| `API_KEY` | Yes | Secret key used to authenticate write requests via the `x-api-key` header |
| `PORT` | Yes | Port the server listens on |

Example `.env`:

```env
DATABASE_URL=file:local.db
API_KEY=your-secret-api-key
PORT=3000
```

## Database Setup

This project uses SQLite (file-based) with Drizzle ORM. Migrations run automatically on server startup — no manual setup required.

Run the development server:

```bash
bun run dev
```

The API is running at [http://localhost:3000](http://localhost:3000).

## API Endpoints

All write endpoints require the `x-api-key` header with the configured `API_KEY` value.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | None | Health check |
| `POST` | `/status-lists` | Required | Create a new status list |
| `PATCH` | `/status-lists/:list_id` | Required | Update an existing status list |
| `GET` | `/status-lists/:list_id` | None | Retrieve a status list JWT |

### POST /status-lists

```json
{
  "id": "<uuid>",
  "jwt": "<status-list-jwt>"
}
```

### PATCH /status-lists/:list_id

```json
{
  "jwt": "<updated-status-list-jwt>"
}
```

Send the `ETag` you got from `GET` (or from the previous `POST`/`PATCH`) in `If-Match`. Without it, or with `If-Match: *`, the server answers `428 Precondition Required`. If the list changed since you read it, it answers `412 Precondition Failed`: read it again, reapply your change and retry. This stops two concurrent updates from overwriting each other.

`GET /status-lists/:list_id` returns the status list as `application/statuslist+jwt`.

## Docker

A multi-arch (AMD64 and ARM64) image is published to GitHub Container Registry for every release. Pin a release tag in production:

```bash
docker pull ghcr.io/sovio-id/status-list-server:<release tag>
```

To build and run it yourself:

```bash
docker build -t status-list-server .
docker run -p 3000:3000 \
  -e DATABASE_URL=file:local.db \
  -e API_KEY=your-secret-api-key \
  -e PORT=3000 \
  status-list-server
```

To use a custom port:

```bash
docker run -p 8080:8080 \
  -e DATABASE_URL=file:local.db \
  -e API_KEY=your-secret-api-key \
  -e PORT=8080 \
  status-list-server
```

With Docker Compose, copy `.env.demo` to `.env`, set `API_KEY`, and run `docker compose up`. The database is kept in the `db-data` volume.

## Project Structure

```
status-list-server/
├── apps/
│   └── server/          # Backend API (Hono)
├── packages/
│   ├── db/              # Database schema, migrations & queries
│   └── env/             # Environment variable validation
```

## Available Scripts

| Script | Description |
|---|---|
| `bun run dev` | Start the server in development mode |
| `bun run build` | Build all packages |
| `bun run check-types` | Check TypeScript types across all packages |
| `bun run db:generate` | Generate Drizzle migration files |
| `bun run db:migrate` | Run database migrations manually |
| `bun run db:studio` | Open Drizzle Studio UI |
| `bun run db:backfill-meta` | Save stored metadata for lists written before it existed, and list any that cannot be read (in Docker: `bun dist/backfill-list-meta.mjs`) |
| `bun run style:check` | Run Biome linter and formatter check |
| `bun run style:fix` | Run Biome linter and auto-fix formatting |

## Contributing, security and releases

- Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Every commit needs a DCO sign-off (`git commit -s`).
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
- Maintainers: see [RELEASING.md](RELEASING.md) for how a release is cut.
- Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Licensed under the [Apache License 2.0](LICENSE.md). See [NOTICE](NOTICE).
