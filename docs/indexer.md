# Indexer

Admin > Indexer shows what the indexing pipeline is doing and lets you tune it.
Indexing reads each new or changed file, catalogues its metadata, makes
thumbnails, looks up its location, and runs face recognition and image
encoding. For how it works inside, see
[Indexing pipeline](design/indexing-pipeline.md).

Indexing starts when you save a collection with **Save and Start Indexing**,
when a watched or scheduled intake folder gets files, or when you use **Scan
for Changes** or **Ad-hoc Intake** on a collection (Admin > Collections).

## What makes it different

Indexing is not one job with one speed knob. Each stage is its own queue, so you
can tune it in two ways:

- **Concurrency**: how many items each stage works on at once.
- **Resource gating**: when stages compete for the same hardware, you decide who
  waits. For example, video compression can be held back while face recognition
  runs, so the CPU is never oversubscribed.

This matters most during the **initial indexing** of a large library, or when
you bring in a big batch of photos and videos. That is when every stage has
plenty of work at once and contention is worst. Tune it to your machine (CPU
only, a GPU, a small NAS) instead of accepting one fixed behaviour. The
geonames rate limit is also enforced for you, so a big batch never overruns it.

## Queues

Each stage of the pipeline has its own queue, shown as a card. Items move
through the stages in a fixed order, and a stage can start on an item as soon
as the previous stage has finished with it.

| Stage | What it does |
|-------|--------------|
| Bring to Collection | Reads the file with exiftool, places it in its album folder, adds it to the database |
| Geo Cache, Geo City Cache | Resolves the location from data already known. No external call |
| Geo Address Lookup, Geo City Lookup | Calls geonames for US locations the caches could not resolve |
| Video Thumbnail, Image Thumbnails | Makes thumbnails |
| Face Recognition, Image Encoding | Sends the image to the ML service for faces and AI-search embeddings |
| Video Compression | Makes a smaller webm copy of each video |

![Indexer queues](../web/assets/indexer-queues.png)

Each card shows a state and four counters:

- **State**: Running, Idle, Paused, or Gated (held back by a resource gate, see
  below).
- **Counters**: active, pending, completed and failed items.
- **Pause / Resume**: stops or restarts one stage. Work already running
  finishes.
- **Concurrency**: how many items the stage works on at once. Type a number and
  apply it.

The page updates live. The refresh button reloads the error list and
reconnects the live view.

If your machine is not fully used during indexing, raise the concurrency of the
busy stages, 1 at a time, until the CPU (or GPU) is fully used.

## Resource Gates

![Resource gates](../web/assets/indexer-resource-gates.png)

Some stages compete for the same hardware. On a CPU-only machine, face
recognition, image encoding and video compression all want the CPU. A **gate**
says: "this stage does not start while that stage is busy". The editor shows
the stages as boxes, and each gate as a dotted arrow with a lock from the
blocking stage to the blocked one.

- **Add a gate**: click one stage, then another. The first blocks the second.
- **Remove a gate**: click the arrow or its lock.
- **Concurrency**: edit it in the stage box.
- **Enable or disable a stage**: use the power icon. Only optional stages have
  one. Bring to Collection and the thumbnail stages are always on.
- **Apply live** validates the changes and applies them without a restart.
  Nothing changes until you press it. **Reset** discards your edits.

A gate that would make two stages wait for each other is rejected. Gates are
independent of the order items flow through the stages, so you can gate any
stage behind any other.

Typical setups:

- **A machine with a GPU**: no gates. Run the two ML stages on the GPU and
  everything else on the CPU.
- **CPU only**: gate image encoding behind face recognition, and video
  compression behind both.

The geonames request limit is separate. It is not drawn as a gate. Set the
hourly and daily limits in Admin > Settings. When a limit is reached the two
geo lookup stages wait until the next hour or day.

## Errors

Failures from any stage are listed at the bottom of the page, most recent first
(up to 50), with a count badge.
