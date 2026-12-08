# Development

Photo-Loka has two parts: the Go server (`go-server/`) and the web frontend
(`web/`). The whole thing is built and released as a single binary.

## Get the code
```bash
git clone https://github.com/mrbrahman/photo-loka.git
cd photo-loka
```

## Go server

Install Go (1.25+, matching `go-server/go.mod`). The official instructions are
at https://go.dev/doc/install; a quick install:
```bash
curl -sL https://go.dev/dl/go1.25.0.linux-amd64.tar.gz | sudo tar -C /usr/local -xz
echo 'export PATH=/usr/local/go/bin:$PATH' >> ~/.bashrc
source ~/.bashrc
```

Build-time system dependencies (needed only to compile, not at runtime):
```bash
sudo apt install build-essential pkg-config libvips-dev
```
(SQLite is compiled from bundled C source and libvips is linked via cgo, so a C
toolchain is required. `libvips-dev` also pulls in the runtime libvips shared
library.)

Then build and run:
```bash
cd go-server
go mod tidy
./build.sh
./photo-loka
```

`build.sh` compiles with the `fts5` and `sqlite_math_functions` SQLite build
tags. On an exact release tag it also bundles/minifies and embeds the `web/`
assets into the binary (`embed_web`); on dev builds the frontend is served from
`../web` on disk, so edits are picked up without rebuilding.

Because of cgo, the binary is platform-specific (x86_64/glibc when built on a
typical Linux box). It runs on a prod machine of the same architecture with a
compatible libvips installed; for other platforms, build on the target.

See [Deployment](#deployment) for getting a built binary onto a prod machine.

## Web frontend

The frontend is plain ES modules and native Web Components with no build step --
`build.sh` serves `web/` from disk on dev builds, so you just edit files and
reload. `esbuild` is only invoked on release-tag builds to bundle and minify the
assets that get embedded into the binary.

Any change under `web/` should bump the `VERSION` constant in `web/sw.mjs` so the
service worker triggers the PWA "new version available" update on installed
clients.

## Tests

Go tests (from `go-server/`; the tags are needed for the SQLite tests):
```bash
go test -tags "fts5 sqlite_math_functions" ./...
```

Browser tests for the web UI live in `e2e/` and use
[Playwright](https://playwright.dev). They run real components in Chromium
against small harness pages (`e2e/harness/`), served by a tiny static server
(`e2e/serve.mjs`). They do not start the Go server or log in, and they touch no
library data. Shoelace loads from the CDN as in the app, so they need network
access.
```bash
cd e2e
npm install
npx playwright install chromium   # once
npm test                          # about 5 seconds
```
`npm test` starts its own static server (port 4173, or `PORT`). To look at a
harness page yourself, run `node serve.mjs` and open
`http://127.0.0.1:4173/search.html`.
Today they cover the search box (`search-bar.spec.mjs`,
`search-suggestions.spec.mjs`): typing, quotes, chips, Backspace and the
suggestion rows, on desktop and phone widths; and the frame dialog
(`frame-dialog.spec.mjs`): its query field and preview. The tests answer the
API calls the components make with Playwright's `page.route`. The search
harness copies how `pl-app-shell` wires the search components together; if
that wiring changes, change `e2e/harness/search.html` to match.

### Checking in the real app

To look at something in the real app without touching your library, run the
dev binary against a throwaway data folder, on another port, with a test
admin:
```bash
mkdir -p /tmp/pl-test/run /tmp/pl-test/data
ln -sfn "$PWD/web" /tmp/pl-test/web     # from the repo root; served as ../web
cd /tmp/pl-test/run                     # not go-server/: .env there is loaded
export DATA_DIR=/tmp/pl-test/data JWT_SECRET=test-only \
       GEONAMES_USERNAME=unused PORT=9100
/path/to/photo-loka/go-server/photo-loka create-user \
  --username test-admin --password <pass> --role admin
/path/to/photo-loka/go-server/photo-loka
```
Then open `http://127.0.0.1:9100` (or drive it with Playwright) and log in.
The library is empty. The server reads `.env` from its working directory, so
starting it from `go-server/` would load your real settings. Delete
`/tmp/pl-test` when done.

## Deployment

These were the deployment options considered. **Option 4 (GitHub Actions) is
what the project settled on** -- pushing a version tag builds and publishes the
binary automatically. Options 1-3 are kept here for reference and for cases
where you want to build/ship manually.

### Option 1: Build on prod (simplest)

If Go and the build-time deps are installed on your prod box:

```bash
cd ~/photo-loka/go-server
git pull
./build.sh
systemctl --user restart photo-loka
```

### Option 2: Build locally, copy binary

Build on your dev machine and transfer the binary. No Go or build tools needed on prod (only the runtime deps).

```bash
# On dev machine: tag so build.sh embeds web assets
git tag v1.0.0
cd go-server
./build.sh
scp photo-loka prod-server:~/.local/bin/
# Optionally push the tag to keep remote in sync: git push --tags

# On prod
systemctl --user restart photo-loka
```

### Option 3: GitHub Releases (manual upload)

Build locally, tag a release, and upload the binary to GitHub.

```bash
# On dev: tag, build, and upload
git describe --tags --abbrev=0   # check last tag (e.g. v0.1.0)
git tag v1.0.0
git push --tags                  # or: git push origin v1.0.0 (to push only this tag)
cd go-server
bash build.sh
gh release create v1.0.0 ./photo-loka --title "v1.0.0" --notes "Release notes"
```

The download experience for the person installing is covered in
[How to install and use](../README.md#how-to-install-and-use) (prebuilt binary into
`~/.local/bin`).

### Option 4: GitHub Actions (automated build on tag push) -- chosen

Pushing a tag triggers a build on GitHub's CI and publishes the binary
automatically. This is the active setup; the workflow lives at
[`.github/workflows/release.yml`](../.github/workflows/release.yml).

Key points from the workflow (see the file for the full definition):
- `go-version` must match `go.mod` (currently 1.25). A lower version fails with a toolchain error.
- `esbuild` is installed because `build.sh` bundles/minifies web assets when building on an exact tag; it is not preinstalled on the runner.
- `libsqlite3-dev` is NOT needed -- `mattn/go-sqlite3` compiles SQLite from bundled C source.
- The runner builds an x86_64/glibc binary dynamically linked to `libvips.so`, so the prod machine must have a compatible libvips installed (see [runtime dependencies](install.md)).

To cut a release:
```bash
git describe --tags --abbrev=0   # check last tag (e.g. v0.1.0)
git tag v1.0.0
git push --tags                  # or: git push origin v1.0.0 (to push only this tag)
# GitHub Actions builds and attaches the binary to the release page automatically
```

The download experience for others is identical to Option 3.
