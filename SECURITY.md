# Security policy

The status list server publishes the revocation and suspension status of verifiable credentials, so a flaw in it can make a revoked credential look valid or the reverse. Please report problems privately.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open **Security > Report a vulnerability** on this repository (https://github.com/sovio-id/status-list-server/security/advisories/new). Do not open a public issue or pull request for a security problem.

Include what you found, how to reproduce it (a request or a stored status list is ideal), the version or image tag, and what an attacker could do with it.

You can expect an acknowledgement within 5 working days. We will keep you informed while we investigate and fix it, and we will credit you in the advisory unless you prefer otherwise.

## Supported versions

Fixes are made on `main` and released as a new tag. Only the latest released version is supported.

## Scope

In scope: the `x-api-key` check on write endpoints, input validation and size limits, concurrency control (`ETag` and `If-Match`), database migrations, and the published container image.

Out of scope: weaknesses in Bun, Hono, libsql or other dependencies (report those to their own projects), deployments that expose the server without TLS or leave the default `API_KEY` in place, and findings that need an already compromised host or database.
