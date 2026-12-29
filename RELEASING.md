# Releasing

A release is a `vX.Y.Z` git tag on `main`. Pushing the tag runs the
[Release workflow](.github/workflows/release.yml), which publishes the Docker image and creates
the GitHub Release. This follows the tag-driven flow of `credebl/agent-controller`.

## Versioning

[Semantic versioning](https://semver.org). The version is the tag; nothing in `package.json`
needs a bump.

| Bump    | Use it for                                                                               |
| ------- | ---------------------------------------------------------------------------------------- |
| `patch` | Bug fixes, dependency updates, internal changes                                          |
| `minor` | New backwards-compatible endpoints or options                                            |
| `major` | Breaking changes to the API, environment variables or stored data that need a migration |

Pre-releases use a suffix, for example `v1.2.0-rc.1`. They are published and marked as
pre-release, but never move the `latest` tag.

## Cutting a release

1. Make sure everything for the release is merged into `main`, and that the latest **CI** run on
   `main` is green in the Actions tab. [CI](.github/workflows/ci.yml) runs the lint, tests, type
   check and build on every pull request and on every push to `main`. The release workflow does
   not run the tests again and does not check the CI result, so check it before you tag.
2. Tag the merge commit on `main` and push the tag:

   ```bash
   git checkout main && git pull
   git tag -s v1.2.3 -m "v1.2.3"
   git push origin v1.2.3
   ```

3. Watch the **Release** run in the Actions tab. It:
   1. checks the tag looks like `vMAJOR.MINOR.PATCH[-prerelease]` and is reachable from `main`;
   2. builds the image on a native AMD64 and a native ARM64 runner;
   3. smoke tests each image with `scripts/smoke-test-image.sh` (the container starts, `/health`
      answers and a database read returns `404` for an unknown list), on SQLite and PostgreSQL;
   4. pushes `…:v1.2.3-amd64` and `…:v1.2.3-arm64`, then the multi-arch manifests;
   5. creates the GitHub Release with notes generated from the pull requests merged since the
      previous tag (grouped by [`.github/release.yml`](.github/release.yml)).

If a step fails, fix the cause, delete the tag (`git push --delete origin v1.2.3`; delete any
GitHub Release that was created) and tag again. Do not move a tag that was published.

## Image

```
ghcr.io/sovio-id/status-list-server
```

| Tag            | What it is                                                                 |
| -------------- | -------------------------------------------------------------------------- |
| `v1.2.3`       | Multi-arch manifest (AMD64 + ARM64)                                        |
| `1.2.3`        | Same, without the `v`                                                      |
| `latest`       | Multi-arch manifest of the highest stable release (not moved by pre-releases) |
| `v1.2.3-amd64` | AMD64 image only                                                           |
| `v1.2.3-arm64` | ARM64 image only                                                           |

Pin a release tag in production instead of `latest`.

## Release notes

Notes come from merged pull request titles and labels, so write PR titles for the reader. Label a
pull request `breaking`, `feature`, `bug` or `skip-changelog` to place it in a section (see
[`.github/release.yml`](.github/release.yml)). Dependabot's `npm` and `docker` labels are grouped
under "Dependencies and build".

## One-time repository setup

- **Package visibility:** the first release creates the GHCR package `status-list-server` under
  the `sovio-id` organisation. Open it under the organisation's *Packages*, link it to this
  repository and set the visibility you want (the repository is public; new packages default to
  private).
- **Workflow permissions:** the workflow sets its own `packages: write` and `contents: write`
  permissions per job; the repository default (read-only) can stay.
- **Tags:** the `protect-main` ruleset covers the default branch only. To stop accidental
  releases, add a tag ruleset for `v*` that restricts who can create tags.
