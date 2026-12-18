package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type removal func(*os.Root, string) error

func removeEntry(r *os.Root, p string) error { return r.Remove(p) }

type inspect func(string) string
type issue struct {
	op, path string
	err      error
	regular  bool
}

func (i *issue) summary() string {
	// Never include raw paths, chat IDs, filenames, command lines or credentials.
	parts := strings.Split(filepath.ToSlash(i.path), "/")
	top := "other"
	switch parts[0] {
	case "codex", "hub", "runner", "roaming", "local", "tmp", "TestProject":
		top = parts[0]
	case ".", ".owner":
		top = "root"
	}
	ext := "other"
	name := strings.ToLower(filepath.Base(i.path))
	for _, suffix := range []string{".sqlite-wal", ".sqlite-shm", ".sqlite", ".db-wal", ".db-shm", ".db", ".jsonl", ".json", ".log", ".lck", ".lock", ".toml", ".txt", ".exe", ".cmd", ".bat", ".dll", ".tmp", ".sock", ".bin"} {
		if strings.HasSuffix(name, suffix) {
			ext = suffix
			break
		}
	}
	if !strings.Contains(name, ".") {
		ext = "none"
	}
	return fmt.Sprintf("op=%s os=%s category=%s depth=%d suffix=%s", i.op, errno(i.err), top, len(parts), ext)
}

// A file that is still in use must not keep the entire new Hub/Runner tree,
// including its disposable credentials, on disk. Skip links and continue
// with independent file and directory siblings. Never delete through links.
func visit(r *os.Root, dir string, remove removal, failed func(issue)) bool {
	d, err := r.Open(dir)
	if err != nil {
		failed(issue{"open", dir, err, false})
		return false
	}
	entries, err := d.ReadDir(-1)
	d.Close()
	if err != nil {
		failed(issue{"list", dir, err, false})
		return false
	}
	complete := true
	for _, entry := range entries {
		name := filepath.Join(dir, entry.Name())
		if name == ".owner" {
			continue
		}
		info, e := r.Lstat(name)
		if errors.Is(e, os.ErrNotExist) {
			continue
		}
		if e != nil {
			failed(issue{"lstat", name, e, false})
			complete = false
			continue
		}
		if reparse(info) || (!info.IsDir() && !info.Mode().IsRegular()) {
			failed(issue{"unsafe-entry", name, errors.New("not a regular entry"), false})
			complete = false
			continue
		}
		op := "unlink"
		if info.IsDir() {
			if !visit(r, name, remove, failed) {
				complete = false
				continue
			}
			op = "rmdir"
		}
		if e = remove(r, name); e != nil && !errors.Is(e, os.ErrNotExist) {
			failed(issue{op, name, e, info.Mode().IsRegular()})
			complete = false
		}
	}
	return complete
}

func (j *job) clean(limit int, interval time.Duration, remove removal, probe inspect) bool {
	started := time.Now()
	marked := true
	last := ""
	calls := 0
	for attempt := 1; attempt <= limit; attempt++ {
		if attempt > 1 {
			time.Sleep(interval)
		}
		if !j.same() || (marked && !j.bound()) {
			j.say("CLEANUP INCOMPLETE: directory identity changed; stopped.")
			return false
		}
		failures := 0
		refuse := false
		record := func(i issue) {
			failures++
			if i.op == "unsafe-entry" {
				refuse = true
			}
			if failures > 3 {
				return
			}
			fingerprint := sha256.Sum256([]byte(j.proof + "|" + i.path))
			line := fmt.Sprintf("%s item=%x", i.summary(), fingerprint[:5])
			if i.regular && calls < 4 && (attempt == 1 || attempt == limit) {
				calls++
				line += " " + probe(filepath.Join(j.dir, i.path))
			}
			if last != line || attempt == limit {
				j.say("CLEANUP RETRY try=%d elapsedMs=%d %s", attempt, time.Since(started).Milliseconds(), line)
			}
			last = line
		}
		if marked && visit(j.root, ".", remove, record) {
			if !j.bound() {
				j.say("CLEANUP INCOMPLETE: owner changed")
				return false
			}
			if err := j.root.Remove(".owner"); err != nil {
				record(issue{"remove-marker", ".owner", err, false})
			} else {
				marked = false
				j.root.Close()
				j.root = nil
			}
		}
		if refuse {
			j.say("CLEANUP INCOMPLETE: links/special files were left untouched.")
			return false
		}
		if !marked && j.same() {
			if e := os.Remove(j.dir); e != nil {
				record(issue{"rmdir", ".", e, false})
			}
			if _, e := os.Lstat(j.dir); errors.Is(e, os.ErrNotExist) {
				j.say("CLEANUP PASS attempts=%d elapsedMs=%d directoryAbsent=true", attempt, time.Since(started).Milliseconds())
				return true
			}
		}
		if attempt == limit {
			j.say("CLEANUP INCOMPLETE attempts=%d blocked=%d elapsedMs=%d", attempt, failures, time.Since(started).Milliseconds())
		}
	}
	return false
}
