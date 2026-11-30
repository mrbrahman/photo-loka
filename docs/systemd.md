# Run the server using systemd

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
