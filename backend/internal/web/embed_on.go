//go:build embedui

package web

import (
	"embed"
	"io/fs"
)

// dist is copied from frontend/dist by `make build` before compiling.
//
//go:embed all:dist
var dist embed.FS

// Embedded returns the PWA build compiled into the binary.
func Embedded() (fs.FS, bool) {
	sub, err := fs.Sub(dist, "dist")
	return sub, err == nil
}
