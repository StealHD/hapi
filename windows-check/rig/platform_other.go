//go:build !windows

package main

import "os"

func reparse(i os.FileInfo) bool             { return i.Mode()&os.ModeSymlink != 0 }
func holders(string) string                  { return "not-windows" }
func watchOwnChildren() (func() int, func()) { return func() int { return -1 }, func() {} }
