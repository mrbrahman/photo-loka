# Architecture

Photo-Loka is one Go binary that serves an HTTP API and a no-build web app.
This page is the map. Detailed designs are linked at the end.

## System

```mermaid
flowchart TD
    B["Browser (PWA) / Frame page"] -->|"HTTPS, JSON, SSE"| S["Go server (Gin)"]
    S -->|HTTP| ML["ML service (optional)<br>faces, CLIP embeddings"]
    S --> X["exiftool<br>(persistent process)"]
    S --> F["ffmpeg, libvips<br>(thumbnails, video)"]
    S --> DB[("SQLite + FTS5<br>metadata, users, frames, config")]
    S --> M[/"Media folders<br>source of truth, watched for new files"/]
    S --> D[/"DATA_DIR<br>thumbnails, faces, runtime config"/]
```

Folders are the source of truth: the database is a catalogue that can be
rebuilt by indexing the folders again.

## Server (`go-server/internal`)

Packages, grouped by role.

**HTTP and access**
- `server`: router setup, middleware wiring, static web assets (embedded in
  release builds, served from disk in dev).
- `auth`: users, sessions, API tokens, auth and admin middleware.
- `authn`: public login, refresh and logout routes.
- `account`: self-service routes under `/api/me`.
- `admin`: admin routes for users, runtime config and jobs.

**Library**
- `collections`: collection CRUD and validation (paths, patterns, intake).
- `albums`: album search and rename (renames the folder on disk).
- `items`: per-item actions (rating, description, rename, move, trash and restore, private).
- `search`: key:value query parser and FTS5 query runner, plus the people
  and places suggested in the search box. See
  [search](../search.md).
- `media`: serves originals and thumbnails; reads EXIF; makes thumbnails and
  compressed video.
- `upload`: browser uploads, staged then handed to intake.
- `dashboard`: library statistics.

**Indexing**
- `indexing`: file placement into albums, metadata writes, the initial scan.
- `pipeline`: the staged indexing orchestrator. See
  [indexing-pipeline](indexing-pipeline.md).
- `queue`: priority work queue with gates, used for every stage.
- `jobs`: folder watchers and scheduled intake.
- `geo`: reverse geocoding. See [geo-resolution](geo-resolution.md).
- `ml`: client and storage for faces and image embeddings.

**Frames and notifications**
- `frames`: pairing, frame state, playlists, the frame event stream.
- `push`: Web Push (VAPID identity, device subscriptions, sending).

**Platform**
- `config`: startup (env) config and the runtime config persisted in the DB.
- `database`: the SQLite handle and versioned migrations.
- `scheduler`: cron jobs.
- `lifecycle`: startup and shutdown orchestration.
- `utils`: folder patterns, EXIF date handling, file filters. See
  [datetime-handling](datetime-handling.md).

### Conventions

- No "class per package". Single-instance state is package-level, set up by an
  `Init`. `database.DB`, `config.Startup` and `config.Runtime` are read
  directly. Structs with constructors are only for types with several live
  instances, such as `queue.Queue`. See [lean-migration](lean-migration.md).
- Route packages expose a package-level `RegisterRoutes`; there are no handler
  structs.
- Schema changes are new numbered, embedded migrations that run in a
  transaction. Data backfills are separate one-time scripts.
- The app is built with the `fts5` and `sqlite_math_functions` tags. CGO is
  required for SQLite and libvips. See [pure-go-build](pure-go-build.md).

### Route groups

| Group | Access |
|-------|--------|
| `/api/authn` | public (login, refresh, logout) |
| `/api/me` | signed-in user (JWT or API token) |
| `/api` | signed-in user. Media routes also accept a paired frame's token cookie |
| `/api/admin` | admin role |
| `/frame` | paired frame token (pairing routes are open) |
| `/health`, `/ping` | public |
| everything else | static web assets |

### Startup and shutdown

Startup: set up logging, check runtime dependencies (ffmpeg, exiftool,
libvips), load startup and runtime config, start the persistent exiftool
process, open the database and run migrations, initialise push, the pipeline,
geo and ML, set up the HTTP server, then run the boot actions: start folder
watchers and scheduled intake (per runtime config), scan for changes, load
frames and their cron jobs, and schedule token cleanup.

Shutdown (SIGINT or SIGTERM): stop the HTTP server with a grace period, stop
cron jobs, watchers and the pipeline queues (the geo rate state is saved), then
close exiftool, libvips and the database.

## Web (`web/`)

Plain ES modules and native Web Components with Shoelace for UI widgets. No
build step: dev serves `web/` from disk, and release builds bundle and embed it.
Third-party libraries (Shoelace, Navigo, Leaflet, cronstrue, dagre and d3) load
through an import map.

- **Entry and routing**: `main` registers components. `router` (Navigo, hash
  routes) applies the login, forced-password-change and admin guards.
- **API layer** (`js/api`): thin fetch wrappers per server area (search,
  albums, collections, media, faces, admin, account, upload, frame, push).
- **App shell**: `pl-app-shell` holds the sidebar, header, collection picker,
  upload entry and the service-worker update banner.
- **Search UI**: `pl-search-bar` (the header box and its suggestions panel)
  and `pl-search-terms` (chips: inside the box or, on phones, in a row under
  the header). The search bar owns the chips (their order, which are not
  searched yet, and where the text field sits among them) and fires
  `pl-search` for the shell to navigate. The shell passes the chips to the
  phone row and the row's clicks back to the bar. With the `field` attribute
  the search bar is a form field instead (the frame dialog's query): it never
  searches, and its chips are the value. Both share `search-query`,
  which mirrors the query syntax for labels and validation. The server stays
  the real parser.
- **Timeline gallery**: `pl-gallery` drives the view. It uses
  `pl-gallery-layout` (geometry and windowed painting), `pl-day-section`,
  `pl-album`, `pl-thumb`, `pl-gallery-controls` and `pl-gallery-index`
  (scroll position). See [gallery-selection](gallery-selection.md).
- **Viewing**: `pl-slideshow`, `pl-slide` and `pl-slide-media`, the item info
  panel `pl-item-info`, and the map `pl-map`.
- **Admin and account pages**: collections, indexer, jobs, users, settings,
  dashboard, frames, and My Account.
- **Frame page**: `frame.html` plus its own module that shows the playlist from
  the server and listens to the frame event stream. It is a separate entry from
  the main app.
- **Service worker** (`sw.mjs`): caches app code per version, detects new
  versions, and receives shared files (PWA share target). See
  [service-worker](service-worker.md).
- **Update rule**: any change under `web/` bumps the `VERSION` in `sw.mjs`.

## How the pieces talk

- **JSON over HTTP** for almost everything.
- **Server-sent events** for live state: indexer progress to the admin page, and
  pause, resume, reload and unpair signals to frames.
- **Web Push** for admin notifications (for example a frame asking to pair).

## Design docs

- [indexing-pipeline](indexing-pipeline.md): stages, routing, gating, config.
- [geo-resolution](geo-resolution.md): GPS to place, caches, rate limits.
- [datetime-handling](datetime-handling.md): capture time and timezones.
- [gallery-selection](gallery-selection.md): long-press and drag-select.
- [service-worker](service-worker.md): PWA caching and update detection.
- [lean-migration](lean-migration.md), [pure-go-build](pure-go-build.md) and
  [logger-init-order-bug](logger-init-order-bug.md): history and future notes.
