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

## Status Lists

A status list is a compressed bit array where each credential has one position (an index). The issuer sets the bits to mark a credential as revoked, suspended or otherwise changed, and verifiers read the list to check. The server supports two formats and keeps each list in the format it was created in.

| | Token Status List | Bitstring Status List |
|---|---|---|
| Spec | [draft-ietf-oauth-status-list](https://datatracker.ietf.org/doc/draft-ietf-oauth-status-list) | [W3C Bitstring Status List v1.0](https://www.w3.org/TR/vc-bitstring-status-list/) |
| Request body | `{ "id", "jwt" }` | `{ "id", "vc" }` |
| Served as | `application/statuslist+jwt` | `application/ld+json` |
| List encoding | zlib, base64url, in the `status_list.lst` claim | multibase `u` + base64url gzip, in `credentialSubject.encodedList` |
| Cache lifetime | `ttl` claim (seconds), never past `exp` | `credentialSubject.ttl` (milliseconds) |

The server does not sign anything and does not verify signatures. Your issuer signs the JWT (or the credential proof) before sending it. The server checks only that the payload is well formed, and stores and serves it unchanged.

### Token Status List

Send the signed Status List Token as `jwt`. The server checks that:

- the JWT has three parts and its payload has a `status_list` claim with `bits` (one of `1`, `2`, `4`, `8`) and a non-empty `lst`;
- `lst` is valid zlib data and is at most 1 MiB once decompressed.

```json
{
  "id": "<uuid>",
  "jwt": "<status-list-jwt>"
}
```

If the token carries a `ttl` or `exp` claim (in seconds), `GET` sends `Cache-Control: public, max-age=<seconds>`. Without either, or once the token has expired, it sends `no-store`.

### Bitstring Status List

Send the full `BitstringStatusListCredential` as `vc`. The server checks that:

- `@context` includes `https://www.w3.org/ns/credentials/v2` and `type` includes `BitstringStatusListCredential`;
- each `credentialSubject` has `type` `BitstringStatusList`, a `statusPurpose` and an `encodedList`;
- `encodedList` starts with `u` and is base64url gzip data, holds at least 131,072 entries (`statusSize` bits each, default 1), and is at most 1 MiB once decompressed;
- there are at most 8 `credentialSubject` entries, and all lists together decompress to at most 4 MiB.

```json
{
  "id": "<uuid>",
  "vc": {
    "@context": ["https://www.w3.org/ns/credentials/v2"],
    "id": "https://example.com/status-lists/1",
    "type": ["VerifiableCredential", "BitstringStatusListCredential"],
    "issuer": "did:example:issuer",
    "validFrom": "2026-01-01T00:00:00Z",
    "credentialSubject": {
      "id": "https://example.com/status-lists/1#list",
      "type": "BitstringStatusList",
      "statusPurpose": "revocation",
      "encodedList": "uH4sIAAAAAAAAE-3BMQEAAADCoPVPbQwfIAAAAAAAAAAAAAAAAAAAAOBuhtJUqwBAAAA",
      "ttl": 300000
    }
  }
}
```

A list of 131,072 empty entries (all zeros) is `"u" + base64url(gzip(16384 zero bytes))`. To make one:

```bash
bun -e 'const { gzipSync } = require("node:zlib"); console.log("u" + gzipSync(Buffer.alloc(16384)).toString("base64url"))'
```

If `credentialSubject.ttl` is set (milliseconds, the shortest one if there are several), `GET` sends `Cache-Control: public, max-age=<seconds>`. Without it, the response is `no-store`.

### What cannot change after creation

Credentials already issued point into a list by index, so an update must keep the list's shape. `PATCH` is rejected with `400` if it changes any of these:

| Format | Fixed after creation |
|---|---|
| Token | `bits`, and the number of entries in `lst` |
| Bitstring | number of `credentialSubject` entries, and for each: `statusSize`, `statusPurpose`, number of entries in `encodedList`, `statusMessages` |

A `PATCH` must use the same format as the stored list (`jwt` for a token list, `vc` for a bitstring list).

## API Endpoints

Write endpoints require the `x-api-key` header with the configured `API_KEY` value. Reads need no authentication.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | None | Health check |
| `POST` | `/status-lists` | Required | Create a new status list |
| `PATCH` | `/status-lists/:list_id` | Required | Update an existing status list |
| `GET` | `/status-lists/:list_id` | None | Retrieve a status list |

`id` and `:list_id` must be UUIDs. Request bodies are limited to 2 MiB, and a body with unknown top-level fields, or with both `jwt` and `vc`, is rejected.

### POST /status-lists

Creates a list. The body is `{ "id", "jwt" }` or `{ "id", "vc" }` as shown above. The response is `201` with `{ "id": "<uuid>" }`, an `ETag` header (the version of the list) and a `Location` header.

```bash
curl -X POST http://localhost:3000/status-lists \
  -H "x-api-key: $API_KEY" \
  -H "content-type: application/json" \
  -d '{"id": "<uuid>", "jwt": "<status-list-jwt>"}'
```

### PATCH /status-lists/:list_id

Replaces the stored list. The body is `{ "jwt" }` or `{ "vc" }`. The response is `200` with `{ "id": "<uuid>" }` and the new `ETag`.

Send the `ETag` you got from `GET` (or from the previous `POST`/`PATCH`) in `If-Match`. Without it, or with `If-Match: *`, the server answers `428 Precondition Required`. If the list changed since you read it, it answers `412 Precondition Failed`: read it again, reapply your change and retry. This stops two concurrent updates from overwriting each other and losing a revocation.

```bash
curl -X PATCH http://localhost:3000/status-lists/<uuid> \
  -H "x-api-key: $API_KEY" \
  -H "content-type: application/json" \
  -H 'if-match: "0"' \
  -d '{"jwt": "<updated-status-list-jwt>"}'
```

### GET /status-lists/:list_id

Returns the stored list as `application/statuslist+jwt` (token) or `application/ld+json` (bitstring), with `ETag` and `Cache-Control` headers. If `If-None-Match` matches the current `ETag`, the server answers `304 Not Modified` without a body, so a verifier can refresh a cached list cheaply.

```bash
curl http://localhost:3000/status-lists/<uuid>
```

### Error responses

Errors are JSON: `{ "error": "<message>" }`. A body that fails validation returns `{ "error": [<validation issues>] }`.

| Status | When |
|---|---|
| `400` | Invalid body, invalid `id`, invalid `If-Match`, wrong format for the stored list, or a change to a fixed field |
| `401` | Missing or wrong `x-api-key` |
| `404` | List not found |
| `409` | `POST` with an `id` that already exists |
| `412` | `If-Match` does not match the current version |
| `413` | Request body larger than 2 MiB |
| `428` | `PATCH` without an `If-Match` ETag (or with `*`) |
| `500` | The stored list cannot be read; see `bun run db:backfill-meta` below |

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
