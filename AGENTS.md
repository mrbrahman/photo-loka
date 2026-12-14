# Project context

Photo-Loka is a no-frills, self-hosted photo/video/audio library for a family.
Single developer and user; many edges are deliberately rough. `README.md` is
the overview (features, install, architecture), with detail in `docs/` (search,
frames, user management, collections, systemd, development) and design docs in
`docs/design/` (start with `architecture.md`). Read the relevant one when a task
touches product behavior. Design docs name packages and components, not files.

## Philosophy (constrains design decisions)

- **Self-hosted, no cloud providers.**
- **Folders are the source of truth.** Users curate photos in folders on disk;
  the tool must keep working with them. Metadata should live in the photo files
  (EXIF) where possible, and the tool must not lock users in. Writing metadata
  back to files is not yet implemented.
- **Shared family space.** The library is one common space, open to everyone in
  the household by default. There are no per-user libraries. Users and roles gate
  access to the app and the admin screens, not ownership of photos. Do not
  introduce per-user ownership of items, albums or collections unless the user
  asks for it.
- **Search** is sensible but not Google-grade: SQLite FTS5 with key:value
  syntax, plus AI search from CLIP embeddings.

## Domain terms

- **Item**: one photo/video/audio file.
- **Album**: a dated, named group of items; on disk it is a folder (pattern set
  per collection, e.g. `2021/2021-10-01 Trip to SVBF`).
- **Collection**: a set of albums (e.g. "My family pics").
- **Indexing**: reading media, cataloguing metadata, generating thumbnails. It
  runs as a staged pipeline of per-stage queues with resource gating.
- **Frame**: a browser paired as a digital photo frame. It is driven by a
  search query, a reset cron and a daily pause range, and is served at
  `/frame.html`. An unpaired browser requests pairing (admins get a push
  notification and approve it in Admin > Frames); the frame then holds an
  opaque token in an HttpOnly cookie (hash in `frames.token_hash`), which
  bypasses user auth on media routes.

## Stack and deployment

- Go server (Gin, SQLite with FTS5, govips/libvips, exiftool, ffmpeg) shipped
  as a single binary. The web UI is plain ES modules and native Web Components
  (Shoelace UI), with no build step. It is a PWA with a service worker.
- Runs as a systemd **user** service. Config comes from env vars or `.env`
  (`DATA_DIR`, `JWT_SECRET`, `GEONAMES_USERNAME`, optional `ML_SERVICE_URL`,
  `PORT`) plus a DB-persisted `runtime-config.json`.
- Dev builds serve `web/` from disk; release-tag builds embed the bundled web
  assets.
- Auth: roles `admin`/`user`. Admins create accounts (no self-signup) in Admin >
  Users; every user has a My Account page (`/app/account`). Accounts can be
  disabled and locked (5 failed logins, admin unlocks), and a new or reset
  password must be changed at next login. The auth middleware loads the user
  from the DB on every request, so role/disable/forced-change apply
  immediately. Sessions are `refresh_tokens` rows (rotated in place, viewable,
  not individually revocable); API tokens are stored hashed in `api_tokens`
  (`pl_` prefix) and revocable. Self-service routes live under `/api/me`
  (`internal/account`). CLI (bootstrap and recovery only): `create-user`, `unlock-user`, `reset-password`.
  `docs/user-management.md` documents it; update it when this changes.
- A read-only role was deliberately deferred to fine-grained access control
  (it needs a `users` table rebuild to widen the role CHECK constraint).

# Development principles

## Workflow: Design before implementation

When user asks for a change or new feature, do NOT jump straight to proposing implementation details or code. Instead:

1. **Ask clarifying questions** - understand the full scope and intent
2. **Discuss design options** - present tradeoffs, get user's preference
3. **Firm up requirements** - agree on behavior, edge cases, UX details
4. **Only then implement** - after the user explicitly says to proceed

Do not conflate "here's how I'd do it" with "let me do it now". The user wants to think through the design collaboratively before any code is written.

**Questions are not implementation requests.** If the user asks "does X need to change?" or "how does Y work?", answer the question. Do not write or modify code unless the user explicitly says to proceed (e.g. "go ahead", "implement it", "make that change"). The bar for starting to code is an explicit directive, not an implied one.

## Design/Development Philosophy

- **Do the right thing** - Never avoid a refactor because "it's minimal lines" or "it doesn't fix a bug". Correctness, clarity and proper design matter regardless of scope. This project is both a product and a learning tool
- Read before writing
- Verify completeness
- Ask when uncertain
- Be systematic, not selective
- **Keep docs in sync** - When a change affects behavior a doc describes, update that doc in the same change. User-facing docs live in `docs/` (plus the `README.md` overview); design docs live in `docs/design/`. Use judgment: skip it for changes that do not alter what a doc says. Design docs name packages and components, not files, so they rarely need edits for a file-level change. Update `docs/design/architecture.md` when a package or major web component is added, removed or changes role. If a doc is wrong or stale and you are not fixing it now, say so rather than leaving it silently

## Communication style

- **Keep replies short** - Long answers are hard to read. Prefer the minimum needed to convey the point. If the reply gets long anyway, summarize your reply at the end with a TLDR section so user doesn't have to go through the whole thing.
- **Pause for input** - When you need a decision or clarification from the user, stop there and ask. Do not assume an answer and proceed
- **Ask questions one at a time** - When there are several clarifying questions, ask only one per reply, wait for the answer, then ask the next. Do not post a numbered list of questions. Let earlier answers shape later questions, and skip ones they make moot
- **Give numbered options** - Frame each question as a short numbered list of options (mark a recommendation if there is one) so the user can answer with just a number. Add a final "other" option only when the choices are not exhaustive

## Go architecture: no boilerplate classes

The Go backend (`go-server/`) deliberately avoids the "class for everything"
pattern (a struct + `New*` constructor + method receivers) where there is no
genuine object. This is a single-process, single-developer app, so blanket
struct-based dependency injection is not worth the boilerplate: its indirection
earns its keep only where there is real per-instance state or a genuine test
seam. There is a growing unit-test suite (e.g. `internal/queue`,
`internal/pipeline`, `internal/utils`), with integration tests planned; where a
test needs to substitute a collaborator, introduce a narrow, purpose-built seam
(as the pipeline does with its injectable queue factory and `Queue` interface)
rather than threading dependencies through constructors everywhere.

Rules going forward:

- **Structs + `New*` only for genuine classes** - i.e. a type that has real,
  mutable, per-instance state AND is (or realistically could be) instantiated
  more than once. The canonical example is `queue.Queue` (three live instances:
  index, video, geo). If there is exactly one instance for the life of the
  process, it is a singleton, not a class.
- **Single-instance state -> package-level.** Fold it into package-level vars
  plus package-level functions. If it needs collaborators or a state file, give
  the package an `Init(...)` that sets the package vars once at startup (mirrors
  `scheduler.Init`, `geo.Init`, `ml.Init`, `indexing.Init`). Otherwise expose
  plain package functions.
- **App-wide resources are globals.** `database.DB` (the `*sql.DB`),
  `config.Startup` (immutable env config), and `config.Runtime` (mutable,
  DB-persisted settings) are package-level singletons read directly as
  `pkg.Name`. Do not thread them through constructors or handler structs.
- **Handlers are package-level.** HTTP handlers register via a package-level
  `RegisterRoutes(rg *gin.RouterGroup, ...)` that wires any collaborators into
  package vars and mounts unexported handler funcs. No `Handler` struct.
- **The DB layer is package functions.** Query/exec helpers are package-level
  functions on the global `database.DB`, not methods on a `*SomethingDB`
  wrapper. When a business-layer function and a raw DB function would collide on
  a name in the same package, keep the DB-layer one unexported (e.g.
  `insertUser`) and let the exported name be the business entry point.
- **Do not reintroduce boilerplate classes.** When adding a feature, default to
  package-level functions + (if needed) an `Init`. Reach for a struct only when
  the "genuine class" bar above is met. If unsure whether something qualifies,
  ask.

## Testing

- Browser tests live in `e2e/` (Playwright; how to run them is in
  `docs/development.md`). They test real web components in a harness page, not
  the user's running server, and must never use the user's data or credentials.
- After changing a web component that has tests (today: the search box,
  `pl-search-bar` / `pl-search-terms` / `search-query.mjs`, and the frame
  dialog `pl-frame-dialog`), run `npm test` in
  `e2e/` before reporting the work as done. Fix failures, or say which fail and
  why.
- When adding or changing behavior of such a component, add or update tests in
  the same change. Test what the user can do and see (typing, clicking, what
  appears), not internals.
- `e2e/harness/search.html` copies how `pl-app-shell` wires the search
  components. If you change that wiring in the shell, change the harness too.
- To check something in the real app (layout, the app shell), run a throwaway
  server as described in `docs/development.md` ("Checking in the real app"):
  its own `DATA_DIR` and port under `/tmp`, and a test admin made with
  `create-user`. Never start it from `go-server/` (it would load the user's
  `.env`), and never use the user's running server, library or account.
- Throwaway scripts and screenshots go under `/tmp`, not in the repo.
- Go tests are run as described under Releasing (with the SQLite build tags).

## Code style rules

- **No non-ASCII characters in code** - Use only ASCII in source files (comments, strings, identifiers). Use plain dashes (`-`) instead of em-dashes, straight quotes instead of curly quotes, etc.
- **Preserve existing comments** - When rewriting on refactoring code, do not remove comments that are still relevant (TODOs, explanation of quirks, workaround notes, commented-out code with rationale). Only remove a comment if the code it describes no longer exists or the concern is fully resolved

## Frontend conventions

- **Confirmation dialogs** - When a web change needs a confirm/cancel (or any
  yes/no) dialog, use the shared `showConfirmDialog` helper in
  `web/js/utils.mjs`. Do NOT hand-roll a new `sl-dialog` or use the native
  `window.confirm`. Signature:
  `showConfirmDialog(title, message, btn1Text = 'OK', btn2Text = 'Cancel')`.
  It appends an `sl-dialog` to `document.body`, and returns a Promise resolving
  to `1` (primary/btn1 clicked), `2` (btn2 clicked), or `false` (dismissed
  without a button). `message` is inserted as HTML, so never pass unsanitized
  user input into it.

- **Responsive breakpoints** - There are three tiers, split by two lines:
  - **`640px`** is the mobile line (phone vs. larger). At `max-width: 640px`
    phone content reflows -- the app shell hides the title, and the gallery,
    gallery-controls, admin-jobs/users, and the upload notice adapt. Default
    any new "phone vs. not" split to `640px`.
  - **`1280px`** is the desktop line, used by the app shell for the sidebar:
    at `max-width: 1280px` (mobile + tablet) the sidebar is a hamburger
    overlay; at `min-width: 1281px` (desktop) it sits in the layout. So the
    three tiers are mobile (<=640px), tablet (641-1280px), and desktop
    (>1280px).

  A few components use other breakpoints for element-specific reasons
  (`768px` for slideshow/map media, `500px` for the collection form's
  two-column grid, `480px` for login) -- keep those as-is; they are not global
  tiers. Prefer CSS media queries over user-agent sniffing.

## Commit message format

- Committing and pushing are never implicit. Do NOT run `git add`, `git commit` or `git push` unless the user explicitly asks in that message (they may ask for a commit, or for commit + push). A request for one does not cover the other. Otherwise, prepare and describe the changes and leave the commit to the user.
- When asked for a commit message:
  * Use Conventional Commits: `type(scope): Summary`.
  * **Type** is one of: `feat` (a new user-visible capability), `fix` (a bug
    fix), `perf` (speed or memory), `refactor` (no behavior change), `docs`
    (documentation only: `docs/`, `README.md`), `test` (tests only), `build`
    (`build.sh`, packaging, dependencies), `ci` (`.github/`), `chore`
    (anything else), `style` (formatting only), `revert`. Choose by the effect,
    not by the file: a fix in `build.sh` that makes a feature work from a
    release build is a `fix`. If a commit mixes types, use the most significant
    one (a `feat` with its docs and tests is a `feat`).
  * **Scope** is `web`, `go-server`, or `go-server,web` for both. Use
    `go-server` for any change under `go-server/` (the bare `server` referred
    to the retired Node.js `server/` and must not be used). Tests are part of
    the change they test: browser tests under `e2e/` go with `web`, and a commit
    that only changes tests is `test(web)`. `docs` and `ci` commits take no
    scope. Changes to agentic config files (e.g. `AGENTS.md`) are
    `chore(agents)`: the scope refers to the file being changed, not to whether
    an agent made the change. Code changes an agent makes use their normal scope.
  * A **breaking change** (for example one that makes users redo a setup step,
    like re-pairing frames) gets `!` after the scope, e.g.
    `feat(go-server,web)!: ...`, and a `BREAKING CHANGE: ...` line at the end of
    the body.
  * Commits from before this convention keep their old prefixes (`web:`,
    `go-server:`, `go-server+web:`, `agents:`); do not rewrite them.
  * After the colon, capitalize the first word, and name the component or
    module when that helps (e.g. `In pl-album-name, ...`)
  * The summary is short and in the imperative mood, without a trailing period
  * Use the body for details if needed
  * Keep it short. Prefer single summary line; only add a brief body when it genuinely aids understanding. Avoid long, exhaustive bullet lists of every touched file -- summarize the change, not the diff
  * Hard-wrap the body at 72 columns, as in earlier commits (check
    `git log` if unsure). Never write the body as one long line. When
    committing with `git commit -m`, pass the wrapped paragraph with real
    newlines (e.g. a `$'...'` string or a second `-m` containing line breaks)

## Releasing

Trigger: the user says something like "cut a release". Releases are tagged
from `develop` (the default branch). GitHub Actions
(`.github/workflows/release.yml`) builds the binary and attaches it to the
release when the tag appears on GitHub.

1. **Pre-flight.** Stop and report if any check fails. Never commit or push
   the user's pending work (commit/push are never implicit).
   - Working tree is clean.
   - On `develop`, in sync with `origin/develop`.
   - There are commits since the last tag (`git describe --tags --abbrev=0`).
   - `go build` and `go test` pass in `go-server/` with the build tags that
     `build.sh` uses: `go build -tags "fts5 sqlite_math_functions" ./...` and
     `go test -tags "fts5 sqlite_math_functions" ./...`. Without the tags the
     SQLite tests fail with "no such module: fts5", which is not a real failure.
   - The browser tests pass: `npm test` in `e2e/`.
   - A release build assembles `web/` by copying files by name (see
     `build.sh`). If files were added at the top level of `web/` since the last
     release, check that `build.sh` copies them.
2. **Version.** Propose the next one: minor bump by default, patch if the
   commits are only `fix` / `perf` ones (no `feat`, no breaking change), ask if
   unsure. Wait for the user to confirm.
3. **Release notes**, from `git log <last-tag>..HEAD`:
   - Strictly what a user can see or do: features, visible improvements, and
     fixes for bugs a user could notice. Leave out everything internal: code
     comments and documentation, refactors, tests, build, CI and dependency
     changes (including no longer loading something from a CDN), and
     performance work with no visible effect.
   - One short sentence on the main theme, then one or two short bullets for
     the main features only, at a high level. No category headings ("New",
     "Fixed" and so on): it should be a quick read.
   - Group related work (even across commits, `go-server` and `web`) under
     one feature, and do not list its parts. Leave out smaller improvements and
     fixes unless they are the main change of the release.
   - Example (v0.47.0), a theme line and two bullets:
     `A friendlier search bar.` / `New search bar with chips and suggestions` /
     `AI search: ai:"phrase" combines with other filters, and ai+ matches plain
     words by AI`.
   - Reword for readability and drop the type and scope.
   - Start from the `feat` commits and the `fix` or `perf` commits that a user
     can notice. Skip `docs`, `test`, `build`, `ci`, `chore` (including
     `chore(agents)`), `refactor` and `style`: they are not app features.
   - Commits from before the Conventional Commits format have no type; judge
     them by what they do, and skip the `agents:` ones.
4. **Publish.** Show the notes, then run without asking again:
   - `gh release create vX.Y.Z --target <HEAD sha> --title vX.Y.Z --notes-file <tmpfile>`
     (this creates the tag on GitHub, which starts the CI build)
   - `git fetch --tags`
5. **Watch CI** (`gh run watch`) and report the result. If it fails, report
   it and ask; do not delete tags or releases on your own.

The release exists without a binary until CI finishes.

## Database migrations

- DDL changes (new/dropped/renamed tables or columns) go in a NEW versioned file under `go-server/internal/database/migrations` (e.g. `013-new-feature.sql`), embedded via `//go:embed`.
- Never edit a committed migration file -- it's frozen. Keep iterating on the current new file until done
- Data migrations (INSERT/UPDATE backfills) are one-time manual scripts prefixed with the version number in `0xx` format (e.g. `012-backfill-capture-time`).
- Fresh installs apply all DDL migrations in order
- To add one: create `NNN-<name>.sql`, then add `{version: N, filename: "migrations/NNN-<name>.sql"}` to the `migrations` slice in `runMigrations()` (`internal/database/database.go`). Each run in a transaction when `PRAGMA user_version < N`; `user_version` is set to `N` after commit (SQLite cannot set it inside a transaction)
- FTS5 tables (`metadata_fts_porter`, `metadata_fts_unicode`) don't support ALTER TABLE -- adding columns means drop+recreate. No rebuild helper exists yet; create one when needed.

## Service Worker version bump (web changes)

Any change under `web/` requires bumping the `VERSION` constant in `web/sw.mjs` to trigger the PWA "New version available" banner. This applies on the dev box too -- the service worker uses the version to detect changes, so bumping is the way to pick up updates without manually refreshing the browser.

- **Patch (1.0.X)** - bug fixes, small style/copy tweaks, no-behavior-change refactors
- **Minor (1.X.0)** - new features/components, additive UI, non-breaking behavior changes
- **Major (X.0.0)** - breaking changes, removed features, large redesigns

Rules: 
- bump in the same commit as the web change
- bump every time a web file changes (each distinct change gets its own bump)
- no skipping versions
- ask if unsure patch vs minor
- server-only changes need no bump

