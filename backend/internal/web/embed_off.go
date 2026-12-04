//go:build !embedui

package web

import "io/fs"

// Embedded reports that this binary was built without the PWA (development
// build); build with -tags embedui to include frontend/dist.
func Embedded() (fs.FS, bool) { return nil, false }
