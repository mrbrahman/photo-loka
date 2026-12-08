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
- Indexing runs as a staged pipeline of per-stage work queues with a configurable resource-gating graph, so contended resources (CPU, GPU, the rate-limited geo API) are not oversubscribed. Tune per-stage concurrency and decide which stages wait for which, which helps most for the initial indexing of a large library or a big batch of photos and videos. Watch live per-stage progress with pause/resume, from the Admin > Indexer page. See [Indexer](docs/indexer.md)
- Upload photos and videos from the browser into a collection (also works as a PWA share target on phones)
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
- Search photos by metadata (album, date, people, location, camera and more) using `key:value` terms, with optional AI search by image content. See [Searching](docs/search.md)

## Flagship feature - Digital Photo Frames!

We take thousands of photos and videos — and rarely see them again.

Traditional digital frames help, but they’re limited by SD cards and manual updates. Content becomes static and quickly outdated.

This system turns any web browser into a centrally managed digital photo frame.

* No SD cards.
* No file copying.
* No device lock-in.


All you do is open `http://<server-ip>/frame.html` on the device, press Request access, then approve the request in Admin > Frames. Each frame is driven by a search query, a reset schedule and a daily pause range.

![Frame Setup](web/assets/frame-setup.png)

Details (pairing, settings, fullscreen, updates, keeping the screen on): [Digital photo frames](docs/frames.md).

Traditional frames are static and manual. This is dynamic, automated, and server-controlled.

Your memories don’t sit in storage — they stay alive!

# Features TODO
**Near future**
- Add/change "tags" (keywords)

**After near future**
- Fine-grained access control (e.g. a read-only role). Basic `admin`/`user` roles exist
- Sharing photos/albums
- In-app self-update: detect a newer release, notify the admin, then self-replace the binary and exit so systemd restarts into the new version (see [Run the server using systemd](docs/systemd.md)). Resolve the real binary path via `os.Executable()` + `filepath.EvalSymlinks` and check that it is user-writable first; warn the admin to update manually if not. This is why `~/.local/bin` is recommended. Library candidates: `creativeprojects/go-selfupdate` (all-in-one), `minio/selfupdate` (atomic swap only), `Masterminds/semver` (version compare only).

# How to install and use

The server is a single Go binary. You can either download a prebuilt release or
build it yourself.

- **Install runtime dependencies** (needed on the machine where Photo-Loka runs)

  | Dependency | Purpose |
  |-----------|---------|
  | [ffmpeg](https://ffmpeg.org/download.html) | Video thumbnail extraction and compression |
  | [exiftool](https://exiftool.org/) 12.78+ | EXIF metadata read/write, GPS timezone resolution, geolocation |
  | libvips (shared library) | Image operations (thumbnails, resize) and HEIC support, via govips |

  On Debian/Ubuntu: `sudo apt install ffmpeg libvips42t64`. exiftool 12.78+ usually
  needs a manual install. See [Runtime dependencies](docs/install.md).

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
  [Development](docs/development.md)).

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
  See [User management](docs/user-management.md) for regular users, resetting
  passwords, and API tokens.

- **Start server**
  ```bash
  photo-loka
  ```
  (If you installed to `~/.local/bin` it is on your `PATH`. For a source build,
  run `./photo-loka` from `go-server/` instead.)

  The server listens on `PORT` (default 9000).

  To run Photo-Loka as a background service that starts on boot, see
  [Run the server using systemd](docs/systemd.md).

- **Open Photo-Loka and log in**

  Visit http://localhost:9000 (or your server's address on `PORT`) and log in
  with the admin account you created above.

- **Setup Collection & Start Indexing**

  Navigate to Admin > Collections in the UI and click "New Collection". Give it a
  name, a path to an existing directory, a folder pattern and one or more intake
  paths. Choose **Save and Start Indexing** to begin, and watch progress on
  Admin > Indexer ([Indexer](docs/indexer.md)). See
  [Setting up a collection](docs/collections.md) for every field.

## User management

Accounts are created by an admin in **Admin > Users** (no self-signup). Roles are
`admin` and `user`. Every user has a **My Account** page for password, sessions
and API tokens. The CLI (`create-user`, `unlock-user`, `reset-password`) works
without the server running and is the way to bootstrap and recover. See
[User management](docs/user-management.md).

# Development

Go server (`go-server/`) plus a no-build web frontend (`web/`), released as a
single binary. See [Development](docs/development.md) for building from source,
the web frontend and deployment.

# Architecture
See [Architecture](docs/design/architecture.md) for the full map and the other design docs.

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

To run Photo-Loka as a background service, see [Run the server using systemd](docs/systemd.md).
