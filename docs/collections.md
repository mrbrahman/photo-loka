# Setting up a collection

In the UI go to Admin > Collections and click "New Collection". Fill in:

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
