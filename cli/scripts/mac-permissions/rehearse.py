"""Run isolated HAPI sessions with a loopback mock model. No production profiles.

Default is headless, under /private/tmp. --phone serves only a bounded test,
never a Hub token, terminal, arbitrary project path, or caller-supplied command.
--gui exercises a temporary GUI LaunchAgent with a project under /private/tmp.
--documents also uses the GUI domain but puts that project in Documents.
Neither installs a login item or changes privacy settings.
"""
import argparse
import json
import os
import plistlib
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from contextlib import ExitStack, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CODEX = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
BUN = shutil.which('bun')
HISTORY = ['client-v1.4.4', 'client-v1.4.5']


def wait_for(check, seconds=30):
    deadline = time.monotonic() + seconds
    last = None
    while time.monotonic() < deadline:
        try:
            value = check()
            if value:
                return value
        except (OSError, ValueError) as error:
            last = error
        time.sleep(.3)
    raise TimeoutError('Isolated operation timed out') from last


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def request(url, body=None, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(url, headers=headers,
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=65) as response:
        return json.load(response)


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        if not self.path.endswith('/responses'):
            return self.send_error(404)
        self.rfile.read(int(self.headers.get('Content-Length', '0')))
        self.server.replies += 1
        uid = str(uuid.uuid4())
        item = dict(id=str(uuid.uuid4()), type='message', role='assistant',
                    content=[dict(type='output_text', text='HAPI OK ' + str(self.server.replies))])
        events = [
            dict(type='response.created', response=dict(id=uid)),
            dict(type='response.output_item.done', item=item),
            dict(type='response.completed',
                 response=dict(id=uid, usage=dict(input_tokens=1, output_tokens=1, total_tokens=2)))
        ]
        data = ''.join('event: ' + e['type'] + '\ndata: ' + json.dumps(e) + '\n\n' for e in events).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@contextmanager
def serve(ip, handler):
    with ThreadingHTTPServer((ip, 0), handler) as service:
        service.replies = 0
        threading.Thread(target=service.serve_forever, daemon=True).start()
        try:
            yield service
        finally:
            service.shutdown()


def stop(child):
    if child and child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=12)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=5)


def seed(env, project, model, log):
    # Explicit profile, no inherited API keys. The real Codex CLI only talks
    # to a deterministic fake provider. No tools or user prompts are supplied.
    (Path(env['CODEX_HOME']) / 'config.toml').write_text(f"""model = "mock-model"
model_provider = "isolated"
approval_policy = "on-request"
sandbox_mode = "read-only"
check_for_update_on_startup = false
[model_providers.isolated]
name = "Isolated mock"
base_url = "http://127.0.0.1:{model.server_port}/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
[feedback]
enabled = false
[projects."{project}"]
trust_level = "trusted"
""")
    child = subprocess.Popen([CODEX, 'app-server', '--listen', 'stdio://'], env=env, cwd=project,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True)
    timer = threading.Timer(50, stop, [child])
    timer.start()

    def rpc(method, **params):
        query = {'method': method, 'params': params}
        if method != 'initialized':
            query['id'] = str(uuid.uuid4())
        child.stdin.write(json.dumps(query) + '\n')
        child.stdin.flush()
        if 'id' not in query:
            return
        for line in child.stdout:
            msg = json.loads(line)
            if msg.get('id') == query['id']:
                require('result' in msg, 'Codex test request failed: ' + method)
                return msg['result']
        raise RuntimeError('Codex exited before completing ' + method)

    try:
        rpc('initialize', clientInfo=dict(name='hapi_lab', title='HAPI Lab', version='1.0.0'),
            capabilities=dict(experimentalApi=True))
        rpc('initialized')
        rpc('project/create', idempotencyKey=str(uuid.uuid4()), name='HAPI Lab', roots=[dict(path=str(project))])
        tid = rpc('thread/start', cwd=str(project))['thread']['id']
        rpc('turn/start', threadId=tid, input=[dict(type='text', text='HAPI isolated test')])
        wait_for(lambda: rpc('thread/read', threadId=tid, includeTurns=True)['thread']['turns'][-1]['status'] == 'completed')
        return tid
    finally:
        timer.cancel()
        stop(child)


class Lab:
    def __init__(self, home, project, model, log):
        self.home, self.project, self.model, self.log = home, project, model, log
        self.runner = self.hub = self.label = None
        self.events = []
        self.key = secrets.token_urlsafe(32)
        self.web = None
        for name in ['runner', 'hub', 'codex', 'tmp']:
            (home / name).mkdir()
        (project / 'HAPI-TEST').mkdir()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        self.base = 'http://127.0.0.1:' + str(self.port)
        self.env = dict(HOME=str(home), HAPI_HOME=str(home / 'runner'),
                        CODEX_HOME=str(home / 'codex'), HAPI_API_URL=self.base, HAPI_CODEX_DESKTOP='1',
                        HAPI_CODEX_APP_SERVER_BIN=CODEX, HAPI_TEST_MARKER=str(home), LANG='en_US.UTF-8',
                        TMPDIR=str(home / 'tmp'), PATH='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
                        NO_PROXY='localhost,127.0.0.1', no_proxy='localhost,127.0.0.1')
        (home / 'runner/settings.json').write_text(json.dumps(dict(apiUrl=self.base, cliApiToken=self.key)))
        self.thread = seed(self.env, project, model, log)

    def api(self, route, body=None):
        return request(self.base + '/api' + route, body, self.jwt)

    def hub_start(self, source):
        stop(self.hub)
        env = dict(self.env, CLI_API_TOKEN=self.key, HAPI_HOME=str(self.home / 'hub'),
                   DB_PATH=str(self.home / 'hub/db.sqlite'), HAPI_LISTEN_HOST='127.0.0.1',
                   HAPI_LISTEN_PORT=str(self.port), HAPI_PUBLIC_URL=self.base,
                   HAPI_IOS_PUSH='off', HAPI_ANDROID_PUSH='off')
        self.hub = subprocess.Popen([BUN, 'src/index.ts', '--no-relay'], cwd=source / 'hub', env=env,
                                    stdout=self.log, stderr=self.log)
        wait_for(lambda: request(self.base + '/health'), 15)
        self.jwt = request(self.base + '/api/auth', dict(accessToken=self.key))['token']
        self.web = source / 'web/dist'

    def runner_start(self, exe, gui=False):
        args = [str(exe), 'runner', 'start-sync', '--workspace-root', str(self.project)]
        if gui:
            # In the current GUI domain only. Never touch com.hapi.runner or ~/Library/LaunchAgents.
            label = 'local.hapi.isolated.' + uuid.uuid4().hex
            plist = self.home / (label + '.plist')
            self.gui_error = self.home / (label + '.err')
            plist.write_bytes(plistlib.dumps(dict(Label=label, RunAtLoad=True, KeepAlive=False,
                ProgramArguments=args, WorkingDirectory=str(self.home), EnvironmentVariables=self.env,
                SoftResourceLimits={'NumberOfFiles': 65536}, StandardErrorPath=str(self.gui_error))))
            domain = 'gui/' + str(os.getuid())
            subprocess.run(['launchctl', 'bootstrap', domain, str(plist)], check=True)
            self.label = domain + '/' + label
        else:
            # Same re-exec request as a direct child from an explicitly responsible process.
            env = dict(self.env, HAPI_DISCLAIM_RESPONSIBILITY=str(os.getpid()))
            self.runner = subprocess.Popen(args, cwd=self.home, env=env, stdout=self.log, stderr=self.log)

    def runner_stop(self):
        if self.label:
            subprocess.run(['launchctl', 'bootout', self.label], check=True)
            self.label = None
        stop(self.runner)
        self.runner = None
        wait_for(lambda: not (self.home / 'runner/runner.state.json').exists(), 20)

    def mark(self, label, start):
        elapsed = int((time.monotonic() - start) * 1000)
        self.events.append([label, str(elapsed) + ' ms'])
        print(time.strftime('%Y-%m-%d %H:%M:%S'), label, elapsed, 'ms', flush=True)

    def active(self):
        return [s for s in self.api('/sessions')['sessions'] if s['active']]

    def settle(self):
        wait_for(lambda: not any(s.get('thinking') for s in self.active()))
        # A job may close itself between the list snapshot and archive. Re-read
        # the exact row before treating that race as a successful shutdown.
        for session in self.active():
            route = '/sessions/' + session['id']
            try:
                wait_for(lambda: not self.api(route)['session']['active'], 2)
            except TimeoutError:
                try:
                    self.api(route + '/archive', {})
                except urllib.error.HTTPError:
                    wait_for(lambda: not self.api(route)['session']['active'], 5)
        wait_for(lambda: not self.active())

    def exchange(self, sid):
        path = '/sessions/' + sid + '/messages'
        before = self.model.replies
        self.api(path, dict(text='HAPI isolated test', localId=str(uuid.uuid4())))
        wait_for(lambda: self.model.replies > before and
                 'HAPI OK ' + str(self.model.replies) in json.dumps(self.api(path)['messages']))
        require(self.model.replies == before + 1, 'Expected one reply per message')

    def run_round(self, title):
        started = time.monotonic()

        def browse():
            if self.label and self.gui_error.exists():
                # Don't print launchd output. It can contain paths or account data.
                error = self.gui_error.read_bytes()[:4096]
                if b'Workspace access' in error:
                    raise RuntimeError('Runner could not access the test project.')
            machine = next((m['id'] for m in self.api('/machines')['machines'] if m['active']), None)
            if machine:
                result = self.api('/machines/' + machine + '/list-directory', dict(path=str(self.project)))
                if any(e['name'] == 'HAPI-TEST' for e in result.get('entries', [])):
                    return machine

        mid = wait_for(browse, 90)
        self.mark(title + ' · 目录可读', started)
        previous = wait_for(lambda: next((s['id'] for s in self.api('/sessions')['sessions']
            if (s.get('metadata') or {}).get('agentSessionId') == self.thread), None))
        started = time.monotonic()
        if not self.api('/sessions/' + previous)['session']['active']:
            self.api('/sessions/' + previous + '/desktop/open', {})
        self.exchange(previous)
        self.mark('原会话收到回复', started)
        started = time.monotonic()
        fresh = self.api('/machines/' + mid + '/spawn', dict(directory=str(self.project),
                         agent='codex', model='mock-model', permissionMode='read-only', startingMode='remote'))
        require(fresh.get('type') == 'success' and fresh['sessionId'] != previous, 'Test spawn failed')
        self.exchange(fresh['sessionId'])
        self.mark('新会话收到回复', started)
        # Desktop workers release themselves after the turn. Do not archive
        # the original row: the next round must open this exact desktop thread.
        wait_for(lambda: not self.api('/sessions/' + previous)['session']['active'])
        self.settle()
        return previous

    def close(self):
        try:
            if self.hub and self.hub.poll() is None and (self.runner or self.label):
                self.settle()
        finally:
            try:
                self.runner_stop()
            finally:
                stop(self.hub)


def web_candidates(home):
    # Pin both old releases and build them outside any user checkout.
    for tag, revision in zip(HISTORY, ['c76663ac4c1015b9a42b4ea0eb25799bf171f424',
                                       'a162eb77421b7704f17be50d7d5807aaa1be4600']):
        dest = home / tag
        dest.mkdir()
        with subprocess.Popen(['git', 'archive', revision], cwd=ROOT, stdout=subprocess.PIPE) as archive:
            subprocess.run(['tar', '-xf', '-', '-C', dest], stdin=archive.stdout, check=True)
            require(archive.wait() == 0, 'Cannot export ' + tag)
        subprocess.run([BUN, 'install', '--frozen-lockfile', '--ignore-scripts'], cwd=dest, check=True)
        subprocess.run([BUN, 'run', 'build:web'], cwd=dest, check=True)
        yield tag, dest
    yield 'candidate', ROOT


def serve_phone(ip, lab, task):
    # Only a one-shot operation with constant inputs. The Hub stays on loopback.
    import re
    require(IPv4Address(ip).is_private and not IPv4Address(ip).is_unspecified,
            'Use an explicit private or loopback IPv4 address')
    prefix = '/lab-' + secrets.token_hex(16) + '/'
    ready, finished = threading.Event(), threading.Event()
    state = {'phase': 'ready', 'events': lab.events}

    class Control(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def safe(self):
            return (self.headers.get('Host') == host and self.path.startswith(prefix)
                    and IPv4Address(self.client_address[0]).is_private)

        def reply(self, body, kind='application/json'):
            self.send_response(200)
            self.send_header('Content-Type', kind + '; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('X-Frame-Options', 'DENY')
            self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if not self.safe():
                return self.send_error(404)
            route = self.path[len(prefix):]
            if not route:
                return self.reply(Path(__file__).with_name('rehearse.html').read_bytes(), 'text/html')
            if route == 'status':
                self.reply(json.dumps(state).encode())
                if state['phase'] in ['done', 'error']:
                    finished.set()
                return
            if lab.web and (route == 'index.html' or re.fullmatch(r'assets/index-[a-zA-Z0-9_-]+\.js', route)):
                asset = lab.web / route
                if asset.is_file() and asset.resolve().is_relative_to(lab.web.resolve()):
                    return self.reply(asset.read_bytes(), 'application/octet-stream')
            self.send_error(404)

        def do_POST(self):
            if (not self.safe() or self.path != prefix + 'run' or self.headers.get('X-HAPI-Lab') != '1'
                    or self.headers.get('Origin') != 'http://' + host):
                return self.send_error(404)
            if not ready.is_set():
                mobile = bool(re.search('iPhone|iPad|Android|Mobile', self.headers.get('User-Agent', '')))
                print('Mobile browser reported:', mobile, flush=True)
                ready.set()
            self.reply(b'{}')

    with serve(ip, Control) as server:
        host = ip + ':' + str(server.server_port)
        print('Open on the test phone within 10 minutes:', 'http://' + host + prefix, flush=True)
        require(ready.wait(600), 'No phone request')
        state['phase'] = 'running'
        try:
            task(state)
            state['phase'] = 'done'
        except Exception:
            state['phase'] = 'error'
            raise
        finally:
            finished.wait(10)


def exercise(lab, args, builds, state):
    if args.runner:
        for idx, (label, source) in enumerate(builds):
            lab.hub_start(source)
            if idx == 0:
                lab.runner_start(args.runner.resolve(strict=True))
                original_pid = lab.runner.pid
            state['build'] = label
            lab.run_round(label)
            require(lab.runner.poll() is None and lab.runner.pid == original_pid, 'Runner was replaced')
        print('Unchanged Runner PID', original_pid)
        return

    exe = args.client.resolve(strict=True)
    lab.hub_start(ROOT)
    for turn in (1, 2):
        state['build'] = 'ordinary-client-' + str(turn)
        lab.runner_start(exe, args.documents or args.gui)
        lab.run_round(state['build'])
        print('PASS Runner PID', json.loads((lab.home / 'runner/runner.state.json').read_text())['pid'])
        lab.runner_stop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--runner', type=Path, help='C3: installed full HAPI executable, run with a separate profile')
    source.add_argument('--client', type=Path, help='Ordinary full Mac client with runner check-access')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--gui', action='store_true', help='Use a temporary GUI LaunchAgent under /private/tmp.')
    mode.add_argument('--documents', action='store_true', help='D2 only, at this Mac. Expect an OS prompt.')
    parser.add_argument('--phone', help='Opt in to one phone run on this private IPv4 address')
    args = parser.parse_args()
    require(not (args.documents or args.gui) or args.client, '--gui and --documents require --client')
    require(BUN and Path(CODEX).is_file(), 'Bun and the ChatGPT desktop Codex CLI are required')
    require((ROOT / 'web/dist/index.html').is_file(), 'Run bun run build:web first')
    os.umask(0o077)
    with ExitStack() as stack:
        home = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='hapi-qa-', dir='/private/tmp')))
        parent = Path.home() / 'Documents' if args.documents else home
        project = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='HAPI-Lab-', dir=parent)))
        if args.client:
            # Probe before desktop seeding or Hub creation, then verify two independent starts.
            for attempt in (1, 2):
                subprocess.run([str(args.client.resolve(strict=True)), 'runner', 'check-access',
                                '--workspace-root', str(project)], cwd=home, check=True, timeout=150,
                               env=dict(HOME=str(home), HAPI_HOME=str(home / 'preflight'), PATH='/usr/bin:/bin'))
                print('PASS local directory check', attempt, flush=True)
        builds = list(web_candidates(home)) if args.runner else []
        log = stack.enter_context((home / 'private.log').open('ab'))
        model = stack.enter_context(serve('127.0.0.1', Mock))
        lab = Lab(home, project, model, log)
        stack.callback(lab.close)
        def run(state):
            exercise(lab, args, builds, state)
        if args.phone:
            serve_phone(args.phone, lab, run)
        else:
            run({})
        print('PASS isolated replies', model.replies - 1, 'including existing and new sessions')


if __name__ == '__main__':
    main()
