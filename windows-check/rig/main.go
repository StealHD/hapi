package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

var pinned string

const executable = "Windows-Test-Engine.exe"

func errno(err error) string {
	var n syscall.Errno
	if errors.As(err, &n) {
		return fmt.Sprintf("%d", n)
	}
	if errors.Is(err, os.ErrNotExist) {
		return "missing"
	}
	return "unknown"
}

func verified(path, want string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return false
	}
	return hex.EncodeToString(h.Sum(nil)) == want
}

func locate() string {
	var paths []string
	if len(os.Args) == 2 {
		p := os.Args[1]
		if i, e := os.Stat(p); e == nil && i.IsDir() {
			p = filepath.Join(p, executable)
		}
		paths = []string{p}
	} else if len(os.Args) == 1 {
		self, err := os.Executable()
		if err != nil {
			return ""
		}
		dir := filepath.Dir(self)
		paths = []string{filepath.Join(dir, executable)}
	}
	for _, p := range paths {
		abs, e := filepath.Abs(p)
		if e != nil || !strings.EqualFold(filepath.Base(abs), executable) || strings.HasPrefix(abs, `\\`) {
			continue
		}
		real, e := filepath.EvalSymlinks(abs)
		if e == nil && !strings.HasPrefix(real, `\\`) && verified(real, pinned) {
			return real
		}
	}
	return ""
}

type job struct {
	dir, proof, report string
	identity           os.FileInfo
	root               *os.Root
	log                *os.File
}

func (j *job) say(format string, a ...any) {
	s := fmt.Sprintf(format, a...)
	fmt.Println(s)
	if j.log != nil {
		fmt.Fprintln(j.log, time.Now().Format("15:04:05.000"), s)
	}
}
func newJob(parent string) (*job, error) {
	p, err := filepath.EvalSymlinks(parent)
	if err != nil {
		return nil, err
	}
	p, err = filepath.Abs(p)
	if err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(p, "HapiWinLab-")
	if err != nil {
		return nil, err
	}
	j := &job{dir: dir, report: dir + "-result.txt"}
	j.identity, err = os.Lstat(dir)
	if err != nil || !j.identity.IsDir() {
		return nil, errors.New("directory identity")
	}
	j.root, err = os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	buf := make([]byte, 24)
	rand.Read(buf)
	j.proof = hex.EncodeToString(buf)
	f, err := j.root.OpenFile(".owner", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	_, err = io.WriteString(f, j.proof)
	e := f.Close()
	if err != nil || e != nil {
		return nil, errors.New("marker write")
	}
	j.log, err = os.OpenFile(j.report, os.O_CREATE|os.O_EXCL|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return nil, err
	}
	return j, nil
}
func (j *job) same() bool {
	fi, e := os.Lstat(j.dir)
	return e == nil && fi.IsDir() && !reparse(fi) && os.SameFile(j.identity, fi)
}
func (j *job) bound() bool {
	if j.root == nil || !j.same() {
		return false
	}
	i, e := j.root.Lstat(".owner")
	if e != nil || !i.Mode().IsRegular() || reparse(i) || i.Size() != int64(len(j.proof)) {
		return false
	}
	b, e := j.root.ReadFile(".owner")
	return e == nil && string(b) == j.proof
}
func (j *job) release() {
	if j.root != nil {
		j.root.Close()
		j.root = nil
	}
	if j.log != nil {
		j.log.Close()
		j.log = nil
	}
}
func (j *job) env() []string {
	var env []string
	for _, item := range os.Environ() {
		key, _, _ := strings.Cut(item, "=")
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "INKITE_") || strings.HasPrefix(key, "TUNWG_") || strings.HasPrefix(key, "BUN_") || strings.HasPrefix(key, "NODE_") || strings.HasPrefix(key, "HAPI_") || strings.HasPrefix(key, "OPENAI_") || strings.HasPrefix(key, "CODEX_") || key == "CLI_API_TOKEN" || key == "DB_PATH" || key == "TEMP" || key == "TMP" || key == "TMPDIR" {
			continue
		}
		env = append(env, item)
	}
	parent := filepath.Dir(j.dir)
	return append(env, "HAPI_HOME="+filepath.Join(j.dir, "runner"), "TEMP="+parent, "TMP="+parent, "TMPDIR="+parent, "INKITE_LAB_JOB="+j.dir, "INKITE_LAB_PROOF="+j.proof, "INKITE_LAB_REPORT_TEMP=1")
}

func (j *job) run(exe, mode, ticket string, stop <-chan string) (bool, bool) {
	if !j.bound() {
		return false, false
	}
	c := exec.Command(exe)
	c.Dir = filepath.Dir(exe)
	c.Env = append(j.env(), "INKITE_ACCEPTANCE="+mode)
	if mode != "fixture" && mode != "check" && mode != "check-phone" && os.Getenv("CODEX_HOME") != "" {
		c.Env = append(c.Env, "INKITE_CODEX_PATH="+os.Getenv("CODEX_HOME"))
	}
	if mode == "phone" {
		c.Stdin = strings.NewReader(ticket + "\n")
	}
	c.Stdout = os.Stdout
	c.Stderr = nil
	if e := c.Start(); e != nil {
		j.say("START ERROR os=%s", errno(e))
		return false, true
	}
	exited := make(chan error, 1)
	go func() { exited <- c.Wait() }()
	timeout := time.After(56 * time.Minute)
	if mode == "check" || mode == "check-phone" {
		timeout = time.After(5 * time.Minute)
	}
	stopOnce := func() {
		if j.bound() {
			_ = j.root.WriteFile("stop-session", []byte(j.proof), 0600)
		}
	}
	for {
		select {
		case err := <-exited:
			b, _ := os.ReadFile(j.report)
			done := strings.Contains(string(b), "remainingChildren=0 activeTickets=0")
			j.say("SESSION EXIT code=%d stopped=%t", c.ProcessState.ExitCode(), done)
			return err == nil && done, done
		case reason := <-stop:
			j.say("STOP_LAUNCHER reason=%s", reason)
			stopOnce()
			stop = nil
			fmt.Println("正在断开本次连接，等待测试进程退出。")
			timeout = time.After(55 * time.Second)
		case <-timeout:
			stopOnce()
			j.say("TIMEOUT cleanup withheld")
			return false, false
		}
	}
}

func official() string {
	u, e := os.UserHomeDir()
	if e != nil {
		return ""
	}
	b, e := os.ReadFile(filepath.Join(u, ".hapi-senmora", "runner.state.json"))
	if e != nil {
		return ""
	}
	var s struct {
		Pid       int
		StartTime string
	}
	if json.Unmarshal(b, &s) != nil || s.Pid <= 0 || s.StartTime == "" {
		return ""
	}
	return fmt.Sprintf("%d/%s", s.Pid, s.StartTime)
}
func (j *job) guide() (func(), error) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	address := listener.Addr().String()
	key := "/" + j.proof
	srv := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Host != address || r.URL.Path != key {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
		b, err := j.root.ReadFile("check-page.html")
		if err != nil || len(b) == 0 {
			io.WriteString(w, "<meta charset=utf-8><meta http-equiv=refresh content=2><p>正在准备独立验收，请保留启动窗口。</p>")
			return
		}
		w.Write(b)
	})}
	go srv.Serve(listener)
	url := "http://" + address + key
	fmt.Println("本机引导页（打不开时在本机浏览器粘贴，勿转发）：\n" + url)
	// The guide belongs to the existing browser, never to the test job.
	sys := os.Getenv("SystemRoot")
	if filepath.IsAbs(sys) {
		open := exec.Command(filepath.Join(sys, "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url)
		if open.Start() == nil {
			go open.Wait()
		}
	}
	return func() { srv.Close() }, nil
}
func main() { os.Exit(mainStatus()) }
func mainStatus() int {
	mode := "local"
	fixture := len(os.Args) == 2 && os.Args[1] == "--fixture"
	phone := len(os.Args) == 2 && os.Args[1] == "--phone"
	check := len(os.Args) == 2 && (os.Args[1] == "--check" || os.Args[1] == "--check-phone")
	if check {
		mode = strings.TrimPrefix(os.Args[1], "--")
		os.Args = os.Args[:1]
	}
	if len(os.Args) > 1 && !fixture && !phone && !check {
		return 64
	}
	if phone {
		mode = "phone"
		os.Args = os.Args[:1]
	}
	if fixture {
		mode = "fixture"
		os.Args = os.Args[:1]
	}
	exe := locate()
	if exe == "" {
		fmt.Println("程序校验失败。请完整解压后从同一文件夹运行。")
		return 3
	}
	var ticket string
	in := bufio.NewReader(os.Stdin)
	stop := make(chan string, 1)
	if !fixture && !check {
		fmt.Println("Windows 原会话验收 · 仅连接本次新建的测试对话。")
		fmt.Println("使用本机 Codex 已登录的账号和模型配置。你发送的消息会消耗真实额度。")
		if phone {
			fmt.Println("手机模式将连接 wincheck.senmora.top。验证通过后再新建测试对话。请勿分享接入码、二维码或页面。")
		} else {
			fmt.Println("直接回车：只用本机浏览器。")
			fmt.Println("输入 P 后回车可通过 wincheck.senmora.top 进行手机测试。")
			fmt.Println("只在自己的测试项目使用，不要把页面、命令行或二维码分享给他人。输入 Q 退出。")
			s, err := in.ReadString('\n')
			if err != nil {
				return 1
			}
			switch strings.ToUpper(strings.TrimSpace(s)) {
			case "P", "4G":
				mode = "phone"
			case "", "L":
			default:
				return 0
			}
		}
		if mode == "phone" {
			fmt.Println("请粘贴本轮 Windows 专用接入码，然后按回车。")
			code, readErr := readPrivateLine(in)
			ticket = strings.ToLower(strings.TrimSpace(code))
			_, syntaxErr := hex.DecodeString(ticket)
			if readErr != nil || len(ticket) != 32 || syntaxErr != nil {
				fmt.Println("PHONE BLOCKED phase=ticket no_session=true")
				return 1
			}
		}
		fmt.Println("请保持 Codex 打开。完成或取消时，在本窗口按回车，仅停止本次测试服务。")
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt)
		go func() {
			_, err := in.ReadString('\n')
			if err == io.EOF {
				stop <- "stdin_eof"
			} else if err != nil {
				stop <- "stdin_error"
			} else {
				stop <- "enter"
			}
		}()
		go func() { <-sig; stop <- "interrupt" }()
	}
	before := ""
	if !check {
		before = official()
	}
	j, err := newJob(os.TempDir())
	if err != nil {
		fmt.Println("临时目录创建失败。")
		return 3
	}
	defer j.release()
	if check {
		// Check-only jobs leave no reports or profiles. Only remove the file we opened.
		defer func() {
			opened, err := j.log.Stat()
			j.log.Close()
			j.log = nil
			if current, e := os.Lstat(j.report); err == nil && e == nil && !reparse(current) && os.SameFile(opened, current) {
				_ = os.Remove(j.report)
			}
		}()
	}
	j.say("WINDOWS ACCEPTANCE windows-preview-20261220.5 mode=%s build=%s", mode, pinned)
	if !fixture && !check {
		defer func() {
			j.log.Sync()
			out := filepath.Join(filepath.Dir(exe), "Result-"+filepath.Base(j.dir)+".txt")
			f, e := os.OpenFile(out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if e == nil {
				data, readErr := os.ReadFile(j.report)
				if readErr == nil {
					_, e = f.Write(data)
				} else {
					e = readErr
				}
				f.Close()
				if e == nil {
					fmt.Println("本次结果：", out)
					return
				}
			}
			fmt.Println("本次结果：", j.report)
		}()
	}
	closePage := func() {}
	if !fixture && !check {
		closePage, err = j.guide()
		if err != nil {
			j.say("GUIDE failed")
			j.clean(3, 200*time.Millisecond, removeEntry, holders)
			return 2
		}
	}
	if !fixture && !check {
		j.say("GUIDE listening=loopback")
	}
	counter, closeCounter := watchOwnChildren()
	defer closeCounter()
	ok, stopped := j.run(exe, mode, ticket, stop)
	closePage()
	if before != "" {
		same := official() == before
		j.say("OFFICIAL runner state pid/start unchanged=%t", same)
		if !same {
			ok = false
		}
	} else if !check {
		j.say("OFFICIAL runner state unavailable")
	}
	if !stopped || !j.bound() {
		j.say("CLEANUP INCOMPLETE stop proof absent")
		return 2
	}
	n := counter()
	deadline := time.Now().Add(12 * time.Second)
	for n > 0 && time.Now().Before(deadline) {
		time.Sleep(300 * time.Millisecond)
		n = counter()
	}
	j.say("DESCENDANTS final=%d", n)
	if n != 0 {
		j.say("CLEANUP INCOMPLETE children still active")
		return 2
	}
	if !j.clean(15, 650*time.Millisecond, removeEntry, holders) {
		return 2
	}
	if !ok {
		return 1
	}
	if check {
		fmt.Println("检查完成。没有启动桌面、创建会话或调用模型。")
		return 0
	}
	fmt.Println("本轮临时目录已清理。真实 Codex 对话保留在 Windows。")
	return 0
}
