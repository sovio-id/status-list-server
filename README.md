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

A status list is a compressed list of bits. Every credential gets one position (index) in this list. The issuer changes the bit to show that a credential is revoked or suspended. The verifier reads the list to check the status of a credential.

This server supports two formats. Each list stays in the format it was created in.

| | Token Status List | Bitstring Status List |
|---|---|---|
| Spec | [draft-ietf-oauth-status-list](https://datatracker.ietf.org/doc/draft-ietf-oauth-status-list) | [W3C Bitstring Status List v1.0](https://www.w3.org/TR/vc-bitstring-status-list/) |
| Request body | `{ "id", "jwt" }` | `{ "id", "vc" }` |
| Served as | `application/statuslist+jwt` | `application/ld+json` |
| List encoding | zlib + base64url, in the `status_list.lst` claim | multibase `u` + base64url gzip, in `credentialSubject.encodedList` |
| Cache time | `ttl` claim (seconds), never more than `exp` | `credentialSubject.ttl` (milliseconds) |

The server does not sign anything and does not verify any signature. Your issuer must sign the JWT (or the credential proof) before sending it. The server only checks that the data is in the correct format, then saves it and serves it as it is.

### Token Status List

Send the signed Status List Token in `jwt`. The server checks these things:

- The JWT has three parts, and its payload has a `status_list` claim with `bits` (one of `1`, `2`, `4`, `8`) and a non-empty `lst`.
- `lst` is valid zlib data, and it is not more than 1 MiB after decompression.

```json
{
  "id": "<uuid>",
  "jwt": "<status-list-jwt>"
}
```

If the token has a `ttl` or `exp` claim (in seconds), `GET` sends `Cache-Control: public, max-age=<seconds>`. If both are missing, or the token is already expired, it sends `no-store`.

### Bitstring Status List

Send the full `BitstringStatusListCredential` in `vc`. The server checks these things:

- `@context` has `https://www.w3.org/ns/credentials/v2`, and `type` has `BitstringStatusListCredential`.
- Every `credentialSubject` has `type` as `BitstringStatusList`, a `statusPurpose` and an `encodedList`.
- `encodedList` starts with `u` and is base64url gzip data. It must have at least 131,072 entries (each entry is `statusSize` bits, default is 1). It must not be more than 1 MiB after decompression.
- There are at most 8 `credentialSubject` entries, and all lists together are not more than 4 MiB after decompression.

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

An empty list with 131,072 entries (all zeros) is `"u" + base64url(gzip(16384 zero bytes))`. You can make one with this command:

```bash
bun -e 'const { gzipSync } = require("node:zlib"); console.log("u" + gzipSync(Buffer.alloc(16384)).toString("base64url"))'
```

If `credentialSubject.ttl` is given (in milliseconds; if there are many subjects, the smallest one is used), `GET` sends `Cache-Control: public, max-age=<seconds>`. If it is not given, the response is `no-store`.

### What cannot be changed after creation

Credentials that are already issued point to a position in the list. So an update must keep the same shape of the list. `PATCH` gives `400` if it changes any of these:

| Format | Cannot be changed |
|---|---|
| Token | `bits`, and the number of entries in `lst` |
| Bitstring | number of `credentialSubject` entries, and for each one: `statusSize`, `statusPurpose`, number of entries in `encodedList`, `statusMessages` |

`PATCH` must use the same format as the stored list: `jwt` for a token list and `vc` for a bitstring list.

## API Endpoints

Write endpoints need the `x-api-key` header with the value of `API_KEY`. Read endpoints do not need any authentication.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | None | Health check |
| `POST` | `/status-lists` | Required | Create a new status list |
| `PATCH` | `/status-lists/:list_id` | Required | Update an existing status list |
| `GET` | `/status-lists/:list_id` | None | Get a status list |

`id` and `:list_id` must be a UUID. The request body can be at most 2 MiB. A body with extra top-level fields, or with both `jwt` and `vc`, is rejected.

### POST /status-lists

Creates a list. The body is `{ "id", "jwt" }` or `{ "id", "vc" }`, as shown above. The response is `201` with `{ "id": "<uuid>" }`, an `ETag` header (version of the list) and a `Location` header.

```bash
curl -X POST http://localhost:3000/status-lists \
  -H "x-api-key: $API_KEY" \
  -H "content-type: application/json" \
  -d '{"id": "<uuid>", "jwt": "<status-list-jwt>"}'
```

### PATCH /status-lists/:list_id

Replaces the stored list. The body is `{ "jwt" }` or `{ "vc" }`. The response is `200` with `{ "id": "<uuid>" }` and the new `ETag`.

Send the `ETag` that you got from `GET` (or from the last `POST`/`PATCH`) in the `If-Match` header. If it is missing, or if it is `If-Match: *`, the server gives `428 Precondition Required`. If the list was changed after you read it, the server gives `412 Precondition Failed`. In this case, read the list again, apply your change again and retry. This way, two updates at the same time cannot overwrite each other and no revocation is lost.

```bash
curl -X PATCH http://localhost:3000/status-lists/<uuid> \
  -H "x-api-key: $API_KEY" \
  -H "content-type: application/json" \
  -H 'if-match: "0"' \
  -d '{"jwt": "<updated-status-list-jwt>"}'
```

### GET /status-lists/:list_id

Returns the stored list as `application/statuslist+jwt` (token) or `application/ld+json` (bitstring), with `ETag` and `Cache-Control` headers. If `If-None-Match` is same as the current `ETag`, the server gives `304 Not Modified` without body. So a verifier can refresh its cached list very cheaply.

```bash
curl http://localhost:3000/status-lists/<uuid>
```

### Error responses

Errors are in JSON: `{ "error": "<message>" }`. If the body fails validation, you get `{ "error": [<validation issues>] }`.

| Status | When |
|---|---|
| `400` | Wrong body, wrong `id`, wrong `If-Match`, wrong format for the stored list, or a change in a field that cannot be changed |
| `401` | `x-api-key` is missing or wrong |
| `404` | List not found |
| `409` | `POST` with an `id` that already exists |
| `412` | `If-Match` is not same as the current version |
| `413` | Request body is more than 2 MiB |
| `428` | `PATCH` without an `If-Match` ETag (or with `*`) |
| `500` | The stored list cannot be read. See `bun run db:backfill-meta` below |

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
