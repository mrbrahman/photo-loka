package server

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestParseAppVersion(t *testing.T) {
	cases := map[string]string{
		"// comment\nconst VERSION = '4.51.0';\nconst CACHE_NAME = `x-${VERSION}`;": "4.51.0",
		"const VERSION = '10.2.33';": "10.2.33",
		"const OTHER = '1.0.0';":     "",
		"":                           "",
	}
	for src, want := range cases {
		if got := parseAppVersion([]byte(src)); got != want {
			t.Errorf("parseAppVersion(%q) = %q, want %q", src, got, want)
		}
	}
}

func TestReadAppVersion(t *testing.T) {
	dir := t.TempDir()
	if got := readAppVersion(http.Dir(dir)); got != "" {
		t.Errorf("no sw.mjs: got %q, want empty", got)
	}
	if err := os.WriteFile(filepath.Join(dir, "sw.mjs"), []byte("const VERSION = '4.51.0';\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readAppVersion(http.Dir(dir)); got != "4.51.0" {
		t.Errorf("got %q, want 4.51.0", got)
	}
	// Re-read on each call: a changed file is picked up without a restart.
	if err := os.WriteFile(filepath.Join(dir, "sw.mjs"), []byte("const VERSION = '4.52.0';\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readAppVersion(http.Dir(dir)); got != "4.52.0" {
		t.Errorf("after change: got %q, want 4.52.0", got)
	}
}
