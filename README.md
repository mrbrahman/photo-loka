# Photo-Loka: Your world in photos!

Photo-Loka is (planned to be) a no frills, self-hosted photos app that helps in organizing and more importantly searching your photos.

![Screenshot](web/assets/Screen-Sizes.jpg)

Currently this project is very much a work-in-progress.

Also, many things are rough around the edges, simply because I'm the sole developer & user. In case someone else comes along that finds this beneficial, at that time we can make things more 'user-friendly'! :-)

# Philosophy

1. We don't want to use cloud providers for personal photo collection.
2. Some of us really care about our media in folders that we have meticulously curated from a long time. With any tool, we want the ability to continue to manage pics in folders.
3. The single source of truth is the photo itself (*). Hence, we want all metadata, including user tags, ML based face / objects labels etc., to go back to the photo, to the extent possible. (TBD - writing metadata back to the photo files is not yet implemented)
4. In the same vein, we also want the tool to utilize the metadata already existing in the photos (updated by device / other tools).
5. In other words, we don't want to be locked-down by any one particular tool (including this one!).
6. Some kind of sensible, not too constrained search is needed, even though it may (will) not be as good as Google.

(*) For those who are not aware, a photo/video taken by a modern camera/phone not only stores the image/video content, but also metadata about the photo/video. For e.g. GPS coordinates, dimensions, orientation, duration for videos etc. There are also provisions to update metadata when they are discovered. For e.g. recognized faces, address based on reverse geo-coding etc.

# A shared family space

Photo-Loka is a family's photo library.

Most photo platforms are built around individual libraries. Each person has their own account and photos, and sharing memories with others means explicitly granting them access. Photo-Loka takes a different approach. It starts with the idea that a family's memories are already shared.

The photo collection is a common space, open to everyone in the household by default. Much like the home you live in, the walls adorned with family photographs, or the albums on a shared bookshelf, these memories belong to the family as a whole. There's no need to share what was never meant to be separate in the first place.

# Key Terms
1. **Item**: The individual media item (photo / video / audio)
2. **Album**: A group of related media items, identified by a date and a descriptive name. For e.g. (`2021-10-01`, `Trip to SVBF`). On disk, these become folders like `2021/2021-10-01 Trip to SVBF` (configurable via the collection's folder pattern).
3. **Collection**: A set of related albums. For e.g. "My family pics", "My small-business pics" etc.
4. **Indexing**: The process of reading media and cataloging metadata to help with search. Also thumbnail generation.

# Current Features

## Media Management
- Support for existing folders and files: Read existing folder structure (specified during collection creation) and index the files found (if any) under respective collections
- Support for new files: 
    * Immediate indexing - Watch one or more 'listen' folders for new files, and as new files become available, bring them into the respective collection and index them
    * Delayed indexing - Schedule a daily 'cron' to watch the setup 'intake' folders, to bring in files to the collection that are 'x' days stale
- Indexing runs as a staged pipeline of per-stage work queues with a configurable resource-gating graph, so contended resources (CPU, GPU, the rate-limited geo API) are not oversubscribed. Tune per-stage concurrency and gates, and watch live per-stage progress with pause/resume, from the Admin > Indexer page.
- Rename albums (similar to renaming folders on a File Explorer program)
- Select files and move them to a different album
- Select files and trash them (with cleanup of associated ML data)
- Mark items as private (search for `private:true` to find them)

## Metadata management
- Index media photos, videos and audio
  - Extract key exif data (metadata), and store in SQLite db
  - Thumbnail generation
  - Face recognition and CLIP image embeddings (powers AI search)
  - Compress video files into smaller webm files
- Mark as favorite / stars (there is no favorite in exif, but there is a 'rating' field)
- Update the description for an item

## Enrichments
- Lookup GPS location
    * First using geolocation api (that comes with exiftool)
    * For US based addresses, use [findNearestAddress](https://www.geonames.org/maps/us-reverse-geocoder.html#findNearestAddress) API (need a registered username)
- Face recognition
    * Detect and cluster faces in photos
    * Name recognized faces (with auto-suggestions from ML and existing names)
    * Rename a known face or reassign a cluster to a different person

## UI features
- Timeline gallery: a Google-Photos-style day-grouped view with sticky day and album sub-headers, items in reverse chronological order. Album names are editable in place; albums whose name matches the collection's placeholder text (e.g. `TBD`) render in a distinct color so you can find unsorted folders.
- Cluster photos on a map
- Slideshow
- Item info panel - view camera, dates, location (with map), recognized faces, and keywords. Edit filename and description
- View Trash and empty/restore
- Search photos based on their metadata, using SQLite FTS5
    1. Github *like* search features (key value pairs)
       e.g. `album_name:trip camera:samsung type:video` (`album:` is also accepted as an alias for `album_name:`)
    2. When multiple conditions are present, by default they are "AND"ed.
        e.g. `album_name:trip camera:samsung type:video`
        will translate as
        `{album_name}: "trip"* AND {camera}: "samsung"* AND {type}: "video"*`
    3. This can be overwritten using the "logical" or "l" input. E.g. `l:or`
    4. The input from "logical" keyword applies to all conditions
        e.g. `album_name:trip camera:samsung type:video l:or`
        will translate as
        `{album_name}: "trip"* OR {camera}: "samsung"* OR {type}: "video"*`
    5. Any un-prefixed condition will be applied to/restricted to all [search-enabled columns](go-server/internal/search/query_builder.go#L15).
       Each un-prefixed term is matched on its own (so `beach f0002` can match an album name and a filename)
       and the terms are combined with the "logical" setting
    6. For advanced needs (including querying non restricted columns - for e.g. `capture_time`), use the "raw"
       input using SQLite FTS syntax. This will be used as-is in the filter.
        e.g.
          - `raw:"metadata match '{album_name}: (states* AND trip*)'"`
          - `raw:"strftime('%W',capture_time)=strftime('%W',date()) and strftime('%Y',capture_time) != strftime('%Y',date())"` (all 'past' photos of current week)
    7. "raw" can be clubbed with other filters, if needed
    8. AI-powered semantic search using image embeddings (needs the ML service)
       - `ai:"sunset on a beach"` is an AI-only term: it finds visually similar photos, with no text match.
         It combines with other conditions like any other term, and can be repeated
         (e.g. `ai:"playing at the beach" ai:"watching sunset" l:or`). Each `ai:` term is one ML call.
       - `ai+` makes every un-prefixed term also match by AI, so `beach "watching sunset" ai+` means
         each term matches by text OR by AI. Without `ai+`, un-prefixed terms never call the ML service.
       - If the ML service is unavailable or fails, a search that uses `ai:` or `ai+` returns an error.
    9. `random:N` returns N random items from whatever the other conditions match
       e.g. `album:trip random:100`, or just `random:200` for 200 random items from the whole library.
       `random:` with no number (or an invalid one) means 5000. It does not change how the other
       conditions combine (`l:or`), and the picked items are shown in the usual order. Every search picks
       a new set. A plain word "random" (no colon) is still a normal text search.

## Flagship feature - Digital Photo Frames!

We take thousands of photos and videos — and rarely see them again.

Traditional digital frames help, but they’re limited by SD cards and manual updates. Content becomes static and quickly outdated.

This system turns any web browser into a centrally managed digital photo frame.

* No SD cards.
* No file copying.
* No device lock-in.

If a device can open a browser — TV, tablet, old laptop, Android TV box — it can become a live photo frame.

All that you do is open `http://<server-ip>/frame.html` in the device's browser. It shows a pairing code, and every admin with notifications enabled gets a push notification. Open Admin > Frames, check that the code matches the one on the frame, and approve the request.

![Frame Setup](web/assets/frame-setup.png)

When approving, you either create a new frame or attach the request to an existing one (for example to replace a TV and keep its settings), and specify
* A name and the collection to show
* A search criteria (refer to 'search photos' in [UI features](#ui-features))
* A display order
* A reset schedule (crontab format) - to auto-refresh the playlist for the frame
* Daily Pause range - to auto pause the frame during that time period

The frame then starts by itself. Photos dissolve into each other and slowly zoom and drift while they are shown (not if the device asks for reduced motion). A paired frame is identified by a secret token kept in the browser (an HttpOnly cookie), not by its IP address. In Admin > Frames you can see whether each frame is online, pause or resume it, edit it, or unpair it (the device goes back to showing a pairing code and its settings are kept). Deleting a frame also unpairs it.

**Fullscreen and installing as an app:** over HTTPS you can install the frame page as its own app (for example "Add to Home screen" or "Install" in Chrome on Android). The installed app opens fullscreen with no interaction. In a plain browser tab, a click, or an Enter or Space key press (a TV remote's select button counts), switches to fullscreen; leave it with Esc or Back, and the next click brings it back, so to stay out of fullscreen do not click the page. In fullscreen the mouse pointer hides after a few idle seconds. iPhone Safari has no page fullscreen, so install it from the Share menu there instead. Use a device that has only the frame installed: where the main app is already installed, Chrome on Android sees the frame page as inside the main app (its scope covers the whole site) and says the app is already installed. If one device needs both, serve the frame from a separate hostname (for example `frame.example.com` pointing at the same server), which makes it a separate site.

**Updates:** a frame reloads itself when there is a new version. It notices a server restart (every release restarts the server) and, over HTTPS, a new service worker, then reloads when the current photo's time is up, so a photo is never cut short and a video plays to its end. In a plain browser tab a reload leaves fullscreen, so one click is needed to go back. After an automatic reload the frame shows a short "Frame reloaded (reason, app version)" notice at the bottom of the screen, and every load logs the app version to the browser console. The version comes from the service worker, or, on plain HTTP where there is none, from the server.

**Keeping the screen on:** the frame page asks the browser to keep the screen awake while it is showing photos. Browsers only allow this on a secure origin (HTTPS or `localhost`). Over plain `http://<server-ip>` the request is silently ignored, so a phone or tablet may turn its screen off after its normal timeout. Either serve the app over HTTPS, or raise or disable the device's own screen timeout.

Frames paired before this change (identified by IP) keep their settings but show as "Not paired": open `/frame.html` on each device and attach its request to the existing frame.

Traditional frames are static and manual. This is dynamic, automated, and server-controlled.

Your memories don’t sit in storage — they stay alive!

# Features TODO
**Near future**
- Add/change "tags" (keywords)

**After near future**
- ~~An actual form to setup collections~~ Done!
- ~~Form to update config and save it to persistent storage (file?)~~ Done!
- ~~Monitor indexer progress~~ Done!
- Enable multiple collections
- Ability to upload photos from device
- Intelligent scrollbar (folder levels?)
- Authorization (role-based access control)
- Sharing photos/albums
- In-app self-update: detect a newer release (compare embedded version against
  the latest GitHub release), notify the admin on login (and via email once
  email config exists), then self-replace the binary and exit so systemd
  restarts into the new version (the systemd unit already uses
  `Restart=always`; see [Run the server using systemd](#run-the-server-using-systemd)). Resolve
  the real binary path via `os.Executable()` + `filepath.EvalSymlinks` (so it
  works wherever it is installed, including symlinks) and check that path is
  user-writable first -- warn the admin to update manually if not (e.g. a
  root-owned `/usr/bin` install). This is why `~/.local/bin` is recommended: a
  user service can rewrite it without root.

  Library options to evaluate at build time (the problem has two layers --
  find/compare/fetch the release, and atomically swap the binary):
  - **All-in-one (detect + download + apply):**
    - `creativeprojects/go-selfupdate` -- actively maintained; GitHub/GitLab/Gitea
      releases, semver compare, asset selection, checksums/signatures. Use
      `DetectLatest` for the login/email notification and `UpdateSelf` only on
      an explicit admin action. Caveat: confirm its asset-name filter matches
      the bare `photo-loka` asset (no OS/arch suffix).
    - `rhysd/go-github-selfupdate` -- the older, well-known predecessor; similar
      idea but less actively maintained (creativeprojects is a maintained fork).
  - **Swap only (you fetch the bytes yourself):**
    - `minio/selfupdate` -- atomic replace with rollback and optional
      checksum/signature verification; maintained fork of the classic
      `inconshreveable/go-update`. Pair with a plain HTTP GET of the release
      asset. Best if we want to fully own the detection/notification UX and
      delegate only the risky file swap.
  - **Version compare only (build detection ourselves):**
    - `Masterminds/semver` or `hashicorp/go-version` -- robust semver parsing
      (handles the `v` prefix, prerelease ordering) for comparing the latest
      GitHub `tag_name` against the embedded `main.version`. The GitHub API call
      (`GET /repos/.../releases/latest`) is trivial, so detection may need no
      library beyond this.

  All of these require the target file to be writable by the process (no
  privilege escalation), so the "warn to update manually" path is needed
  regardless of choice.

# How to install and use

The server is a single Go binary. You can either download a prebuilt release or
build it yourself.

- **Install runtime dependencies** (needed on the machine where Photo-Loka runs)

  Photo-Loka shells out to ffmpeg and exiftool, and links the libvips shared
  library at runtime:

  | Dependency | Purpose |
  |-----------|---------|
  | [ffmpeg](https://ffmpeg.org/download.html) | Video thumbnail extraction and compression |
  | [exiftool](https://exiftool.org/) 12.78+ | EXIF metadata read/write, GPS timezone resolution, geolocation |
  | libvips (shared library) | Image operations (thumbnails, resize) and HEIC support, via govips |

  Most of these come straight from your package manager:
  ```bash
  # ffmpeg + libvips runtime library (libvips42t64 on recent Ubuntu/Debian; libvips42 on older)
  sudo apt install ffmpeg libvips42t64
  ```

  **exiftool 12.78+**: the distro package is often too old. Check with
  `exiftool -ver`; if it is below 12.78, install a recent build. exiftool is not
  a single self-contained binary -- the tarball ships the `exiftool` script plus
  an adjacent `lib/` directory it needs -- so extract it somewhere stable and
  symlink the script onto your `PATH`:
  
  ```bash
  # Download to a temp dir; only the extracted files need to persist.
  curl -L "https://sourceforge.net/projects/exiftool/files/Image-ExifTool-13.59.tar.gz/download" -o /tmp/Image-ExifTool-13.59.tar.gz
  mkdir -p "$HOME/.local/lib"
  tar -xzf /tmp/Image-ExifTool-13.59.tar.gz -C "$HOME/.local/lib"
  rm /tmp/Image-ExifTool-13.59.tar.gz
  ln -sf "$HOME/.local/lib/Image-ExifTool-13.59/exiftool" "$HOME/.local/bin/exiftool"
  exiftool -ver   # should show 13.59
  ```

- **Install the binary**

  Grab a prebuilt binary from the [Releases](https://github.com/mrbrahman/photo-loka/releases)
  page. A good location is `~/.local/bin` (usually on `PATH`, no root needed):
  ```bash
  mkdir -p ~/.local/bin
  # Latest release (always resolves to the newest stable release):
  curl -L -o ~/.local/bin/photo-loka https://github.com/mrbrahman/photo-loka/releases/latest/download/photo-loka
  # Or pin a specific version:
  # curl -L -o ~/.local/bin/photo-loka https://github.com/mrbrahman/photo-loka/releases/download/v1.0.0/photo-loka
  chmod +x ~/.local/bin/photo-loka
  # ensure it's on PATH (most distros already include ~/.local/bin):
  command -v photo-loka || { echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc; source ~/.bashrc; }
  photo-loka --help
  ```
  Config lives in `DATA_DIR` (`runtime-config.json` is created there), and env
  vars can come from a `.env`, exported variables, or systemd -- so the binary
  is standalone and nothing needs to sit beside it.

  Prebuilt binaries are x86_64 Linux (glibc) and still require the runtime
  dependencies above (ffmpeg, exiftool, libvips). On other platforms (ARM,
  musl/Alpine, macOS, Windows), build from source instead (see
  [Development](#development)).

- **Configure**

  The server reads config from environment variables (a `.env` file in the
  working directory is loaded automatically if present):
  ```bash
  # Required
  DATA_DIR=/path/to/data/folder
  JWT_SECRET=your-secret-key-change-this
  GEONAMES_USERNAME=your-geonames-username

  # Optional
  ML_SERVICE_URL=http://localhost:8000    # default
  PORT=9000                               # default
  ```
  `runtime-config.json` is auto-created in `DATA_DIR` on first run and can be
  edited via the Admin > Settings page.

- **Create a user**

  Create an admin account so you can log in (this is a CLI command and does not
  need the server running -- it uses the same `DATA_DIR`/`JWT_SECRET` config):
  ```bash
  photo-loka create-user --username admin --password pass123 --role admin
  ```
  See [User management](#user-management) for regular users, resetting
  passwords, and API tokens.

- **Start server**
  ```bash
  photo-loka
  ```
  (If you installed to `~/.local/bin` it is on your `PATH`. For a source build,
  run `./photo-loka` from `go-server/` instead.)

  The server listens on `PORT` (default 9000).

  To run Photo-Loka as a background service that starts on boot, see
  [Run the server using systemd](#run-the-server-using-systemd).

- **Open Photo-Loka and log in**

  Visit http://localhost:9000 (or your server's address on `PORT`) and log in
  with the admin account you created above.

- **Setup Collection & Start Indexing**

  Navigate to the Admin > Collections page in the UI and click "New Collection". Fill in:
  - **Collection Name** and **Collection Path** (must be an existing directory)
  - **Album Type**: FOLDER_ALBUM (files organized in date folders) or VIRTUAL_ALBUM
  - **Folder Pattern**: moustache-style format with tokens `{{yyyy}}`, `{{mm}}`, `{{dd}}`, and `{{album}}` (must be the last token). Example: `{{yyyy}}/{{yyyy}}-{{mm}}-{{dd}} {{album}}` produces folders like `2021/2021-01-01 New Year`.
  - **Placeholder Album Name**: text to use as the album name when intake creates a new folder for files with no obvious album (e.g. `TBD`). Albums matching this text are highlighted in the gallery as needing review. Empty disables the placeholder.
  - **Intake Paths**: one or more paths where new files arrive, with a method:
    - *Immediate* - watches the folder in real-time (fsnotify)
    - *Scheduled* - runs on a cron schedule for files that are N days stale
    - *On-demand* - only indexes when manually triggered

  When you save the collection, choose **Save and Start Indexing** to create it
  and kick off indexing immediately (or **Save Only** to create it without
  indexing). Watch live progress on the Admin > Indexer page, which also has
  pause/resume and concurrency controls.

  Tip: if you notice your system resources are not fully utilized during
  indexing, increase the indexer concurrency (raise it by 1 at a time until
  resources are fully utilized).

## User management

Accounts are created and managed by an admin from **Admin > Users** (works on a
phone: tap a user to get their actions). There is no self-signup.

Roles: `admin` (everything, including the Admin screens) and `user` (the whole
library, no Admin screens).

### Admin > Users
- **Add user**: username (3-32 letters, digits, `.`, `_`, `-`), optional email,
  role and a temporary password. The user must change that password at their
  first login. The **Generate** button makes a readable random one.
- **Edit details**: username, email, role (you cannot change your own role).
- **Reset password**: sets a new temporary password. The user is logged out
  everywhere and must choose a new password at next login. Also clears a lock.
- **Unlock account**: a user is locked after 5 failed logins and stays locked
  until an admin unlocks them.
- **Disable / enable account**: a disabled user cannot log in, is logged out
  everywhere, and their API tokens are deleted. Nothing else is deleted.
- **API tokens**: list and revoke any user's tokens.

Role changes, disabling and forced password changes take effect on the user's
next request (the server checks the account on every request, not only when the
login token expires).

### My Account
Every user has **My Account** (user menu, top right):
- **Profile**: change your email. The email is only stored for now; nothing is
  sent to it.
- **Change password**: requires the current password and logs out all your
  other devices.
- **Sessions**: the devices you are logged in on (view only).
- **API tokens**: create, list and revoke tokens for scripts. A token is shown
  once when created. Use it like this:
  ```bash
  curl -H "Authorization: Bearer <token>" http://localhost:9000/api/admin/getIndexerStatus
  ```
  Or place the authorization in `.curlrc`. Tokens are stored hashed, can be
  revoked at any time, and stop working if the account is disabled.

### CLI
The CLI works without the server running. It is how you create the first admin
and how you recover when no admin can log in:

```bash
# Create admin user (CLI-created accounts are not forced to change the password)
photo-loka create-user --username admin --password pass123 --role admin

# Create regular user, with an optional email
photo-loka create-user --username john --password pass123 --role user --email john@example.com

# Unlock a locked account
photo-loka unlock-user --username john

# Recovery: set a new temporary password (e.g. the only admin forgot theirs).
# Also clears a lock and logs the user out everywhere; they must choose a new
# password at next login.
photo-loka reset-password --username admin --password temp-pass-123
```

API tokens are created in My Account (there is no CLI for them).

**Note**: tokens made by older versions were self-contained JWTs. They keep
working until they expire, but cannot be listed or revoked. Changing
`JWT_SECRET` invalidates them (and logs everybody out).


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

See [go-server/README.md](go-server/README.md) for deployment options (build on
prod, copy binary, GitHub Releases, GitHub Actions).

## Web frontend

The frontend is plain ES modules and native Web Components with no build step --
`build.sh` serves `web/` from disk on dev builds, so you just edit files and
reload. `esbuild` is only invoked on release-tag builds to bundle and minify the
assets that get embedded into the binary.

Any change under `web/` should bump the `VERSION` constant in `web/sw.mjs` so the
service worker triggers the PWA "new version available" update on installed
clients.

# Architecture
## Main
- Go server (single binary, Gin framework)
- SQLite 3 database
- Native web components for front end

## Supporting
- Sqlite3 provided FTS5 for searches
- libvips (via govips) for image operations
- go-exiftool (wraps external exiftool) for metadata read / write
- Use browser native features (HTML5) to play videos

# Notes

## Run the server using systemd

Run Photo-Loka as a **user** service (`systemctl --user`) rather than a
system/root service:

- **Least privilege**: it only needs your photos and `DATA_DIR`, so running as
  root gives it far more access (and blast radius) than it needs.
- **File ownership stays sane**: media, thumbnails, and the database are owned
  by your user, not root, matching the folders you already curate.
- **No root, self-contained**: binary in `~/.local/bin`, unit in
  `~/.config/systemd/user/` -- setup, updates, and logs never need `sudo`, and
  uninstalling is just removing your files.

The examples below are for a **user** service (note the `--user` flag and the
`~/.config/systemd/user/` path). Lingering is enabled so the service runs
without an active login session.

* Create/edit the unit with `systemctl --user edit`, so you do not have to
  remember where the file lives (systemd writes it to the right place and runs
  `daemon-reload` for you on save):
  ```bash
  systemctl --user edit --force --full photo-loka.service
  ```
  The `--full` flag edits the entire unit (not just a drop-in override) and
  `--force` lets you create it if it does not exist yet. Paste the following
  into the editor and save:
  ```ini
  [Unit]
  Description=Photo-Loka Server

  [Service]
  ExecStart=%h/.local/bin/photo-loka
  # Config via Environment= lines (values quoted for safety). Required:
  Environment="DATA_DIR=/path/to/data/folder"
  Environment="JWT_SECRET=your-secret-key-change-this"
  Environment="GEONAMES_USERNAME=your-geonames-username"
  # Optional (defaults shown):
  Environment="ML_SERVICE_URL=http://localhost:8000"
  Environment="PORT=9000"
  # Alternative: use a .env file instead of the Environment= lines above.
  # Uncomment both -- the .env is loaded from WorkingDirectory, and the leading
  # '-' makes systemd tolerate a missing file.
  # WorkingDirectory=%h/photo-loka
  # EnvironmentFile=-%h/photo-loka/.env
  Restart=always
  RestartSec=5

  [Install]
  WantedBy=default.target
  ```
* Enable and start it (enable lingering so it runs without an active login):
  ```bash
  systemctl --user enable --now photo-loka.service
  loginctl enable-linger $USER
  ```
* Use the following commands to start/restart/stop etc
  ```bash
  alias start='systemctl --user start photo-loka.service'
  alias stop='systemctl --user stop photo-loka.service'
  alias rs='systemctl --user restart photo-loka.service'
  ```
* Use the following for checking logs in `journalctl`
  ```bash
  # logs from the start of the service
  alias log='journalctl --user -u photo-loka.service --all --no-hostname'
  # similar to `tail -50f`
  alias logs='journalctl --user -f -u photo-loka.service --all --no-hostname --lines 50'
  # just logs from today
  alias lt='journalctl --user -u photo-loka.service --all --no-hostname --since today'
  ```
