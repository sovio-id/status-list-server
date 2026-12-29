# status-list-server

A small server to manage status lists: [Token Status List (TSL)](https://datatracker.ietf.org/doc/draft-ietf-oauth-status-list) and [Bitstring Status List](https://www.w3.org/TR/vc-bitstring-status-list/). With this server, a credential issuer can publish and update the status of verifiable credentials, for example revoked or suspended.

Issuers need an API key to create or update a status list. Anyone can read a list without any authentication, and this is how verifiers check a credential. The server stores the signed status list that the issuer sends (a Token Status List JWT or a Bitstring Status List credential) and gives back the same list. The server does not sign anything. Signing is done by the issuer.

## Features

- **TypeScript** - Finds type mistakes early and makes development easier
- **Hono** - Small and fast server framework
- **Bun** - Runs the server
- **Drizzle** - ORM for TypeScript, used to work with the database
- **SQLite or PostgreSQL** - SQLite stores the data in one file. PostgreSQL is for running more than one server
- **Biome** - Checks and formats the code

## Getting Started

First, install the dependencies:

```bash
bun install
```

## Environment Variables

Create a `.env` file in the `apps/server` folder and add these variables:

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | Which database to use, SQLite or PostgreSQL. See [Database Setup](#database-setup) |
| `API_KEY` | Yes | Secret key for write requests. Clients send it in the `x-api-key` header |
| `PORT` | Yes | Port on which the server runs |

Example `.env`:

```env
DATABASE_URL=file:local.db
API_KEY=your-secret-api-key
PORT=3000
```

## Database Setup

The server works with SQLite and PostgreSQL. There is no separate setting for the database type. The server decides it from how `DATABASE_URL` starts:

| | SQLite | PostgreSQL |
|---|---|---|
| `DATABASE_URL` starts with | `file:` | `postgres://` or `postgresql://` |
| Example | `file:local.db` | `postgres://user:password@localhost:5432/status_list` |
| Good for | One server, simple setup | Two or more servers, managed backups |

The API is the same for both. The tables are created and updated automatically when the server starts.

If you change `DATABASE_URL`, restart the server. The old lists do not move to the new database by themselves. See [Move from SQLite to PostgreSQL](#move-from-sqlite-to-postgresql).

### Use SQLite

Set the path of the file. If the file is not there, the server creates it:

```env
DATABASE_URL=file:local.db
```

This path is from the `apps/server` folder. You can also give a full path, for example `file:/var/lib/status-list/local.db`. The folder must already exist.

### Use PostgreSQL

1. Create a user and an empty database. An admin user is not needed for the server, but the user must be the owner of the database:

   ```sql
   CREATE ROLE status_list LOGIN PASSWORD 'choose-a-password';
   CREATE DATABASE status_list OWNER status_list;
   ```

   Only to try it on your machine, you can start one with Docker:

   ```bash
   docker run -d --name status-list-db -p 5432:5432 \
     -e POSTGRES_USER=status_list \
     -e POSTGRES_PASSWORD=choose-a-password \
     postgres:18-alpine
   ```

2. Set the URL in `apps/server/.env`:

   ```env
   DATABASE_URL=postgres://status_list:choose-a-password@localhost:5432/status_list
   ```

   If the password has special characters, write them in URL form. For example, `@` becomes `%40` and `/` becomes `%2F`.

3. Start the server.

More about PostgreSQL:

- **Version:** tested on PostgreSQL 14, 16 and 18.
- **TLS:** add `?sslmode=require` to the URL. To also check the server certificate, use `?sslmode=verify-full`. If the certificate is from a private CA, set `NODE_EXTRA_CA_CERTS` to the CA file.
- **Many servers:** they can start at the same time, and only one of them runs the migrations. Each server opens up to 10 connections.
- **PgBouncer:** transaction mode works, but `max_prepared_statements` must be more than 0.

## Start the Server

Start the server in development mode:

```bash
bun run dev
```

Now the API is running at [http://localhost:3000](http://localhost:3000). If you have set some other `PORT`, use that port.

To answer faster, each server keeps recently read lists in memory, up to 64 MB. Before every answer, it checks the version in the database, so an update is visible immediately on all servers. If you ever change a list directly in the database, also increase its `version`.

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

For every release, a Docker image is published to GitHub Container Registry. It works on both AMD64 and ARM64 machines. In production, always use a fixed release tag:

```bash
docker pull ghcr.io/sovio-id/status-list-server:<release tag>
```

To build the image yourself:

```bash
docker build -t status-list-server .
```

To run it with SQLite, keep the file in a volume. Otherwise the lists are lost when the container is removed:

```bash
docker run -p 3000:3000 \
  -v status-list-data:/app/data \
  -e DATABASE_URL=file:/app/data/status-list.db \
  -e API_KEY=your-secret-api-key \
  -e PORT=3000 \
  status-list-server
```

To run it with PostgreSQL:

```bash
docker run -p 3000:3000 \
  -e DATABASE_URL=postgres://user:password@host:5432/status_list \
  -e API_KEY=your-secret-api-key \
  -e PORT=3000 \
  status-list-server
```

Inside a container, `localhost` is the container itself. If PostgreSQL runs on your own machine with Docker Desktop, use `host.docker.internal` as the host.

To use some other port, for example 8080, change it in both places: `-p 8080:8080` and `-e PORT=8080`.

To use Docker Compose, follow these steps:

1. Copy `.env.demo` to `.env`.
2. Set `API_KEY` in `.env`.
3. Run `docker compose up`.

This uses SQLite, and the database is stored in the `db-data` volume.

To use PostgreSQL with Docker Compose, also set `POSTGRES_PASSWORD` in `.env` (only letters and numbers), and run:

```bash
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up
```

This starts a PostgreSQL container also, and its data is stored in the `postgres-data` volume. `DATABASE_URL` is set automatically, and the value in `.env` is not used.

## Move from SQLite to PostgreSQL

The copy script moves all the lists to PostgreSQL. Versions stay the same, so the ETags that clients already have will still work.

1. Take a backup of the SQLite file.
2. Upgrade the server to this version and start it once on SQLite, so that its database is up to date.
3. Stop the server. Any update made during the copy will be lost.
4. Create an empty PostgreSQL database.
5. Run the script:

   ```bash
   SOURCE_DATABASE_URL=file:/full/path/to/local.db \
   DATABASE_URL=postgres://user:password@host:5432/status_list \
   bun run db:copy-to-postgres
   ```

   In Docker, use `bun dist/copy-to-postgres.mjs` with the same two variables, and mount the volume that has the SQLite file.
6. Set `DATABASE_URL` of the server to the PostgreSQL URL and start it.

The script checks every list after copying. If anything fails, nothing is saved in PostgreSQL. It only reads the lists from SQLite, and it stops if PostgreSQL already has lists.

## Project Structure

```
status-list-server/
├── apps/
│   └── server/          # Backend API (Hono)
├── packages/
│   ├── db/              # Database schema, migrations and queries
│   └── env/             # Checks the environment variables
```

## Available Scripts

| Script | Description |
|---|---|
| `bun run dev` | Start the server in development mode |
| `bun run build` | Build all packages |
| `bun run --filter server compile` | Build the server as one file, `apps/server/dist/bin/server`. It runs without Bun, but only on the same OS and CPU type where you build it |
| `bun run check-types` | Check TypeScript types in all packages |
| `bun run db:generate` | Create Drizzle migration files for SQLite and PostgreSQL |
| `bun run db:migrate` | Run database migrations manually |
| `bun run db:studio` | Open Drizzle Studio to see the database in the browser |
| `bun run db:backfill-meta` | For old lists that do not have saved metadata, create and save it. Also shows the lists that cannot be read. In Docker, use `bun dist/backfill-list-meta.mjs` |
| `bun run db:copy-to-postgres` | Copy all lists from SQLite to PostgreSQL. See [Move from SQLite to PostgreSQL](#move-from-sqlite-to-postgresql) |
| `bun run style:check` | Check the code with Biome (linting and formatting) |
| `bun run style:fix` | Check the code with Biome and fix the problems that can be fixed automatically |

## Contributing, security and releases

- Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. Every commit must have a DCO sign-off (`git commit -s`).
- If you find a security issue, please report it privately. Do not open a public issue for it. The steps are in [SECURITY.md](SECURITY.md).
- For maintainers: the steps to make a release are in [RELEASING.md](RELEASING.md).
- Everyone must follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

This project is under the [Apache License 2.0](LICENSE.md). Please also see [NOTICE](NOTICE).
