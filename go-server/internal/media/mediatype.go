package media

import (
	"path/filepath"
	"strings"
)

// videoExts lists the file extensions treated as video (lower case, with dot).
var videoExts = map[string]bool{
	".mp4": true, ".mov": true, ".avi": true, ".mkv": true, ".wmv": true,
	".flv": true, ".webm": true, ".m4v": true, ".3gp": true,
}

// IsVideoExt reports whether a file name, path or bare extension (".MOV")
// names a video format, ignoring case. It is a cheap guess from the name alone;
// the authoritative media type is the MIME type exiftool reports (see
// ExtractMetadata).
func IsVideoExt(pathOrExt string) bool {
	return videoExts[strings.ToLower(filepath.Ext(pathOrExt))]
}
