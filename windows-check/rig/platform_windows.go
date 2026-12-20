//go:build windows && amd64

package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

func reparse(i os.FileInfo) bool {
	data, ok := i.Sys().(*syscall.Win32FileAttributeData)
	return !ok || i.Mode()&os.ModeSymlink != 0 || data.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

var kernel = syscall.NewLazyDLL("kernel32.dll")

// Count the current launcher and processes which inherit its new empty
// job. No limits, kill-on-close, shutdown or process termination are used.
func watchOwnChildren() (func() int, func()) {
	disabled := func() int { return -1 }
	noop := func() {}
	create := kernel.NewProc("CreateJobObjectW")
	assign := kernel.NewProc("AssignProcessToJobObject")
	query := kernel.NewProc("QueryInformationJobObject")
	if create.Find() != nil || assign.Find() != nil || query.Find() != nil {
		return disabled, noop
	}
	h, _, _ := create.Call(0, 0)
	if h == 0 {
		return disabled, noop
	}
	done := func() { _ = syscall.CloseHandle(syscall.Handle(h)) }
	self, e := syscall.GetCurrentProcess()
	if e != nil {
		done()
		return disabled, noop
	}
	if ok, _, _ := assign.Call(h, uintptr(self)); ok == 0 {
		done()
		return disabled, noop
	}
	return func() int {
		var a struct {
			Times                                 [4]int64
			Faults, Processes, Active, Terminated uint32
		}
		ok, _, _ := query.Call(h, 1, uintptr(unsafe.Pointer(&a)), unsafe.Sizeof(a), 0)
		if ok == 0 || a.Active == 0 {
			return -1
		}
		return int(a.Active) - 1
	}, done
}

type rmProcessInfo struct {
	PID                                uint32
	Start                              syscall.Filetime
	App                                [256]uint16
	Service                            [64]uint16
	Kind, Status, Session, Restartable uint32
}

// Read-only inquiry for one failed, owned file. Restart Manager does not
// enumerate every possible lock. A zero count is not proof of no handles.
func holders(path string) string {
	if unsafe.Sizeof(rmProcessInfo{}) != 668 {
		return "RM=unsupported-layout"
	}
	var system [32768]uint16
	n, _, _ := kernel.NewProc("GetSystemDirectoryW").Call(uintptr(unsafe.Pointer(&system[0])), uintptr(len(system)))
	if n == 0 || n >= uintptr(len(system)) {
		return "RM=no-system-path"
	}
	lib := syscall.NewLazyDLL(filepath.Join(syscall.UTF16ToString(system[:n]), "rstrtmgr.dll"))
	start, end := lib.NewProc("RmStartSession"), lib.NewProc("RmEndSession")
	register, list := lib.NewProc("RmRegisterResources"), lib.NewProc("RmGetList")
	if start.Find() != nil || end.Find() != nil || register.Find() != nil || list.Find() != nil {
		return "RM=unavailable"
	}
	var h uint32
	var key [33]uint16
	result, _, _ := start.Call(uintptr(unsafe.Pointer(&h)), 0, uintptr(unsafe.Pointer(&key[0])))
	if result != 0 {
		return fmt.Sprintf("RM=start-%d", result)
	}
	defer end.Call(uintptr(h))
	p, e := syscall.UTF16PtrFromString(path)
	if e != nil {
		return "RM=invalid-path"
	}
	files := [1]*uint16{p}
	result, _, _ = register.Call(uintptr(h), 1, uintptr(unsafe.Pointer(&files[0])), 0, 0, 0, 0)
	runtime.KeepAlive(files)
	if result != 0 {
		return fmt.Sprintf("RM=register-%d", result)
	}
	var count, need, reason uint32
	var rows [32]rmProcessInfo
	count = uint32(len(rows))
	result, _, _ = list.Call(uintptr(h), uintptr(unsafe.Pointer(&need)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&rows[0])), uintptr(unsafe.Pointer(&reason)))
	if result != 0 || count > uint32(len(rows)) {
		return fmt.Sprintf("RM=list-%d required=%d", result, need)
	}
	output := fmt.Sprintf("RM=ok reported=%d", count)
	for idx, entry := range rows[:count] {
		if idx >= 6 {
			break
		}
		label := "other"
		app := strings.ToLower(syscall.UTF16ToString(entry.App[:]))
		switch {
		case strings.Contains(app, "hapi-windows-lab"):
			label = "lab"
		case strings.Contains(app, "codex"):
			label = "codex"
		case strings.Contains(app, "explorer"):
			label = "explorer"
		case entry.Kind == 3:
			label = "service"
		}
		output += fmt.Sprintf(" pid=%d/%s", entry.PID, label)
	}
	return output
}

// Prevent the private test code from being echoed on an interactive console.
// A pipe belongs to a headless test controller and has no console echo.
func readPrivateLine(in *bufio.Reader) (string, error) {
	h := syscall.Handle(os.Stdin.Fd())
	var mode uint32
	if err := syscall.GetConsoleMode(h, &mode); err == nil {
		set := kernel.NewProc("SetConsoleMode")
		if ok, _, err := set.Call(uintptr(h), uintptr(mode&^4)); ok == 0 {
			return "", err
		}
		defer set.Call(uintptr(h), uintptr(mode))
	} else if info, e := os.Stdin.Stat(); e != nil || info.Mode()&os.ModeCharDevice != 0 {
		return "", err
	}
	value, err := in.ReadString('\n')
	fmt.Println()
	return value, err
}
