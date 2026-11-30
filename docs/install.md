# Runtime dependencies

Photo-Loka shells out to ffmpeg and exiftool, and links the libvips shared
library at runtime. They are needed on the machine where Photo-Loka runs.

| Dependency | Purpose |
|-----------|---------|
| [ffmpeg](https://ffmpeg.org/download.html) | Video thumbnail extraction and compression |
| [exiftool](https://exiftool.org/) 12.78+ | EXIF metadata read/write, GPS timezone resolution, geolocation |
| libvips (shared library) | Image operations (thumbnails, resize) and HEIC support, via govips |

## ffmpeg and libvips

```bash
# libvips42t64 on recent Ubuntu/Debian; libvips42 on older
sudo apt install ffmpeg libvips42t64
```

## exiftool 12.78+

The distro package is often too old. Check with `exiftool -ver`; if it is below
12.78, install a recent build. exiftool is not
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
