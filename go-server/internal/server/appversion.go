package server

import (
	"io"
	"net/http"
	"regexp"
)

// swVersionRe matches the VERSION constant in web/sw.mjs, which is bumped with
// every change under web/ (see AGENTS.md).
var swVersionRe = regexp.MustCompile(`const VERSION = '([^']+)'`)

// readAppVersion returns the web app version the server is serving, read from
// sw.mjs, or "" if it cannot be read. It is read on each call: the file is
// small, frames connect rarely, and dev builds serve web/ from disk where it
// changes without a restart.
func readAppVersion(webFS http.FileSystem) string {
	f, err := webFS.Open("/sw.mjs")
	if err != nil {
		return ""
	}
	defer f.Close()
	src, err := io.ReadAll(f)
	if err != nil {
		return ""
	}
	return parseAppVersion(src)
}

func parseAppVersion(src []byte) string {
	m := swVersionRe.FindSubmatch(src)
	if m == nil {
		return ""
	}
	return string(m[1])
}
