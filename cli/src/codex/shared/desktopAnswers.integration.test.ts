import { expect, it, onTestFinished, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { supportsWindowsControl } from '@/member/windowsDesktop';
import type { SessionBootstrapResult } from '@/agent/sessionFactory';
import type { ApiSessionClient } from '@/api/apiSession';
import type { AgentState, Metadata } from '@/api/types';
import { RPC_METHODS } from '@hapi/protocol/rpcMethods';
import { CodexAppServerClient } from '../codexAppServerClient';
import { asyncQuestionReplies } from './asyncQuestions';
import { record } from './gateway';
import { initializeSharedClient } from './launch';
import { SharedCodexRoot } from './root';

async function startServer(home: string, cwd: string, name: string) {
    const socket = join(home, name + '.sock');
    const endpoint = 'unix://' + socket;
    const child = spawn(process.env.HAPI_CODEX_APP_SERVER_BIN ?? 'codex', ['app-server', '--listen', endpoint], {
        cwd, stdio: ['ignore', 'ignore', 'pipe'],
        env: { HOME: home, CODEX_HOME: join(home, 'codex'), PATH: process.env.PATH, LANG: 'en_US.UTF-8',
            NO_PROXY: 'localhost,127.0.0.1', CODEX_APP_SERVER_USE_LOCAL_DAEMON: '0' }
    });
    let log = '';
    child.stderr.on('data', data => { log += data.toString(); });
    onTestFinished(async () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        const exit = once(child, 'exit');
        child.kill('SIGTERM');
        const force = setTimeout(() => child.kill('SIGKILL'), 3000);
        try { await exit; } finally { clearTimeout(force); }
    });
    await once(child, 'spawn');
    await vi.waitFor(async () => {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Codex exited: ${log}`);
        await access(socket);
    }, { timeout: 10_000 });
    return endpoint;
}

async function configureModel(codexHome: string, cwd: string, testDynamicTool = true) {
    let asked = false;
    let selected = false;
    const model = createServer((request, response) => {
        if (!request.url?.endsWith('/responses')) { response.writeHead(404).end(); return; }
        let body = '';
        request.setEncoding('utf8').on('data', chunk => { body += chunk; });
        request.on('end', () => {
            const id = randomUUID();
            const { input } = JSON.parse(body) as { input: Array<{ role?: string; content?: Array<{ text?: string }> }> };
            // The choice label is also in the tool arguments. Only a user reply should select this branch.
            const blue = input.filter(item => item.role === 'user').some(item =>
                item.content?.some(part => asyncQuestionReplies(part.text ?? '').some(reply => reply.answer === 'Blue')));
            let item;
            const texts = input.filter(i => i.role === 'user').flatMap(i => i.content?.map(p => p.text) ?? []);
            if (texts.includes('WINDOWS_ORIGINAL')) {
                item = { type: 'message', role: 'assistant', id: 'msg_' + id,
                    content: [{ type: 'output_text', text: texts.includes('WINDOWS_FOLLOWUP') ? 'SAME_THREAD' : 'ORIGINAL' }] };
            } else if (!asked) {
                asked = true;
                item = { type: 'function_call', call_id: 'mock_q', name: 'request_user_input_async',
                    arguments: JSON.stringify({ questions: [{ title: 'Color?', options: ['Red', 'Blue'] }] }) };
            } else if (blue && !testDynamicTool) {
                item = { type: 'message', role: 'assistant', id: 'msg_' + id,
                    content: [{ type: 'output_text', text: 'BLUE_BRANCH' }] };
            } else if (blue && !selected) {
                selected = true;
                item = { type: 'function_call', call_id: 'mock_select', name: 'select_color',
                    arguments: JSON.stringify({ color: 'Blue' }) };
            } else {
                item = { type: 'message', role: 'assistant', id: 'msg_' + id,
                    content: [{ type: 'output_text', text: selected ? 'BLUE_BRANCH' : 'WAITING' }] };
            }
            const events = [{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', item },
                { type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }];
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
        });
    });
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    onTestFinished(async () => {
        model.closeAllConnections();
        await new Promise<void>(resolve => model.close(() => resolve()));
    });
    const { port } = model.address() as { port: number };
    await writeFile(join(codexHome, 'config.toml'), `model = "gpt-6.1-sol"
model_provider = "isolated_mock"
cli_auth_credentials_store = "file"
approval_policy = "on-request"
sandbox_mode = "read-only"
check_for_update_on_startup = false
[features]
send_message_to_user_async = true
[model_providers.isolated_mock]
name = "Isolated test"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
[feedback]
enabled = false
[projects.${JSON.stringify(cwd)}]
trust_level = "trusted"
`);
}

function mockHub(cwd: string) {
    let receive: Parameters<ApiSessionClient['onUserMessage']>[0] | undefined;
    const consumed = new Set<string>();
    const rpc = new Map<string, (raw: unknown) => Promise<unknown>>();
    const messages: unknown[] = [];
    let metadata: Metadata = { path: cwd, host: 'test', flavor: 'codex' };
    let state: AgentState = {};
    const session = {
        sessionId: randomUUID(), getMetadata: () => metadata,
        updateMetadata(fn: (value: Metadata) => Metadata) { metadata = fn(metadata); },
        updateAgentState(fn: (value: AgentState) => AgentState) { state = fn(state); },
        rpcHandlerManager: { registerHandler: (name: string, fn: (raw: unknown) => Promise<unknown>) => rpc.set(name, fn) },
        sendAgentMessage(body: unknown) { messages.push(body); },
        on() {}, onUserMessage(fn: typeof receive) { receive = fn; }, onCancelQueuedMessage() {}, onRetryQueuedMessage() {}, onReconnect() {},
        sendUserMessage() {}, sendSessionEvent() {}, emitSessionReady() {}, keepAlive() {}, syncNativeQueuedMessage() {},
        emitMessagesConsumed(ids: string[]) { ids.forEach(id => consumed.add(id)); }, setSteerDeliveryState() {},
        emitSteerIndeterminate() {}, sendSessionDeath() {}, async flush() {}, close() {}
    } as unknown as ApiSessionClient;
    const bootstrap = { session, workingDirectory: cwd, metadata, sessionInfo: { agentState: state } } as SessionBootstrapResult;
    const submit = (text: string, id: string) => receive!({ role: 'user', content: { type: 'text', text } }, id);
    return { bootstrap, state: () => state, rpc, messages, submit, consumed };
}

// The Windows member uses stdio, not the Mac socket adapter. Exercise the
// real transport with a temporary home and a loopback-only model on both OSes.
it.skipIf(process.env.HAPI_RUN_SHARED_CODEX_TESTS !== '1').each(['message', 'answer', 'held message', 'held answer', 'restart message', 'restart answer'])(
    'Windows stdio project preserves the original thread and confirms one %s', async kind => {
        const restart = kind.startsWith('restart');
        const held = restart || kind.startsWith('held');
        const message = kind.endsWith('message');
        const dir = await realpath(await mkdtemp(join(tmpdir(), 'hapi-win-desktop-')));
        onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }));
        const cwd = join(dir, 'win 项目');
        const home = join(dir, 'codex');
        const binary = process.env.HAPI_CODEX_APP_SERVER_BIN ?? 'codex';
        await Promise.all([mkdir(cwd), mkdir(home)]);
        vi.stubEnv('CODEX_HOME', home);
        vi.stubEnv('CODEX_APP_SERVER_USE_LOCAL_DAEMON', '0');
        onTestFinished(() => { vi.unstubAllEnvs(); });
        await configureModel(home, cwd, false);
        const owner = new CodexAppServerClient({ binary, codexHome: home, cwd });
        onTestFinished(() => owner.disconnect());
        const completed = vi.fn();
        owner.setNotificationHandler((method, params) => { if (method === 'turn/completed') completed(params); });
        await initializeSharedClient(owner);
        expect(await supportsWindowsControl(owner)).toBe(true);
        const { thread: { id: threadId } } = await owner.request<{ thread: { id: string } }>('thread/start', {
            cwd, dynamicTools: [{ name: 'select_color', description: 'Test', inputSchema: { type: 'object' } }]
        });
        await owner.request('turn/start', { threadId, input: [{ type: 'text', text: message ? 'WINDOWS_ORIGINAL' : 'ask' }] });
        await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce(), { timeout: 15_000 });
        const view = mockHub(cwd);
        const authorize = vi.fn(async () => {});
        const createReader = () => new SharedCodexRoot(view.bootstrap, {
            directory: dir, generation: randomUUID(), endpoint: '', attached: true, desktop: 'view',
            windowsDesktop: { source: { home, binary }, authorize },
            settingsFor: () => undefined, create: async () => { throw new Error('Unexpected fork'); }, end: async () => {}
        });
        let root = createReader();
        onTestFinished(() => root.close(false));
        await root.prepare();
        await root.bind(threadId, {}, false);
        await root.activate();
        expect(record(await root.client.request('thread/loaded/list', {})).data).not.toContain(threadId);
        expect(root.desktopMode).toBe('view');
        const releaseDesktop = async () => {
            if (held) {
                await vi.waitFor(async () => {
                    expect(root.desktopMode).toBe('queue');
                    expect(record(await owner.request('thread/queue/list', { threadId })).data).toHaveLength(1);
                }, { timeout: 5000 });
                expect(record(await root.client.request('thread/loaded/list', {})).data).not.toContain(threadId);
            }
            if (restart) {
                // Lose the mobile observer after queue ACK. No new submission
                // from the Hub or phone may be needed to observe this delivery.
                const pending = record(await owner.request('thread/queue/list', { threadId })).data;
                await root.close(false);
                root = createReader();
                await root.prepare();
                await root.bind(threadId, {}, false);
                await root.activate();
                expect(record(await owner.request('thread/queue/list', { threadId })).data).toEqual(pending);
                expect(record(await root.client.request('thread/loaded/list', {})).data).not.toContain(threadId);
            }
            await owner.disconnect({ gracefulTimeoutMs: 1500 });
        };
        if (!held) await releaseDesktop();
        if (message) {
            const id = randomUUID();
            view.submit('WINDOWS_FOLLOWUP', id);
            view.submit('WINDOWS_FOLLOWUP', id);
            if (held) await releaseDesktop();
            await vi.waitFor(async () => {
                if (held) await root.pollDesktop();
                expect(view.consumed.has(id)).toBe(true);
                expect(view.messages).toContainEqual(expect.objectContaining({ type: 'message', message: 'SAME_THREAD' }));
            }, { timeout: 15_000 });
        } else {
            const [id] = Object.keys(view.state().requests ?? {});
            expect(view.state().requests?.[id]?.desktopAnswer).toBe('ready');
            const answers = { [JSON.stringify(['request_user_input_async', 'mock_q', 0])]: { answers: ['Blue'] } };
            const submit = view.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
            await expect(submit({ id, answers })).resolves.toMatchObject({ ok: true });
            if (held) await releaseDesktop();
            await vi.waitFor(async () => {
                await root.pollDesktop();
                expect(view.state().completedRequests?.[id]).toMatchObject({ status: 'resolved', answers });
                expect(view.messages).toContainEqual(expect.objectContaining({ type: 'message', message: 'BLUE_BRANCH' }));
            }, { timeout: 15_000 });
            await expect(view.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!({ id, answers })).rejects.toMatchObject({ code: 'permission_request_inactive' });
        }
        expect(authorize).toHaveBeenCalled();
        expect(record(await root.client.request('thread/queue/list', { threadId })).data).toEqual([]);
        await vi.waitFor(async () => {
            const turns = record(await root.client.request('thread/turns/list', { threadId, sortDirection: 'asc', itemsView: 'full' })).data;
            expect(turns).toHaveLength(2);
            expect(record((turns as unknown[])[1]).status).toBe('completed');
        }, { timeout: 5000 });
        // Keep the foreground lease alive just like an open phone page.
        // This must not renew an input reservation after a settled answer.
        await vi.waitFor(async () => {
            await view.rpc.get(RPC_METHODS.WatchCodexDesktop)!({});
            expect(await root.canReleaseDesktop()).toBe(true);
        }, { timeout: 5000 });
        authorize.mockRejectedValue(new Error('Project access revoked'));
        await expect(root.client.request('thread/queue/add', { threadId, input: [{ type: 'text', text: 'blocked' }] }))
            .rejects.toThrow('Project access revoked');
        expect(record(await root.client.request('thread/queue/list', { threadId })).data).toEqual([]);
    }, 45_000);

// Both real app-servers share only this fixture's Codex home. The wake callback
// simulates the desktop opening the deep link, without launching a GUI.
it.skipIf(process.env.HAPI_RUN_SHARED_CODEX_TESTS !== '1' || process.platform === 'win32')(
    'answers a completed desktop turn from a separate view and resumes the same owner exactly once', async () => {
        const home = await realpath(await mkdtemp('/tmp/hapi-desktop-answer-'));
        onTestFinished(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
        const cwd = join(home, 'work');
        const codexHome = join(home, 'codex');
        await Promise.all([mkdir(cwd), mkdir(codexHome)]);
        vi.stubEnv('CODEX_HOME', codexHome);
        onTestFinished(() => { vi.unstubAllEnvs(); });
        await configureModel(codexHome, cwd);
        const owner = new CodexAppServerClient({ endpoint: await startServer(home, cwd, 'owner') });
        onTestFinished(() => owner.disconnect());
        const completed: unknown[] = [];
        const actions: unknown[] = [];
        let actionTime = 0;
        owner.setNotificationHandler((method, params) => {
            if (method === 'turn/completed') completed.push(params);
        });
        owner.setServerRequestHandler(request => {
            actionTime = performance.now();
            actions.push(request);
            const allowed = request.method === 'item/tool/call' && record(request.params).tool === 'select_color';
            owner.respond(request.id, { success: allowed, contentItems: [{ type: 'inputText', text: allowed ? 'Color selected' : 'Unexpected request' }] });
        });
        await initializeSharedClient(owner);
        const { thread: { id: threadId } } = await owner.request<{ thread: { id: string } }>('thread/start', {
            cwd, dynamicTools: [{ name: 'select_color', description: 'Apply the chosen color',
                inputSchema: { type: 'object', properties: { color: { type: 'string' } }, required: ['color'], additionalProperties: false } }]
        });
        await owner.request('thread/metadata/update', { threadId, gitInfo: { sha: null } });
        await owner.request('turn/start', { threadId, input: [{ type: 'text', text: 'Pick a color' }] });
        await vi.waitFor(() => expect(completed).toMatchObject([{ threadId, turn: { status: 'completed' } }]), { timeout: 15_000 });

        const view = mockHub(cwd);
        const queue = async () => record(await owner.request('thread/queue/list', { threadId })).data;
        let queued: unknown;
        const wake = vi.fn(async () => {
            queued = await queue();
            await owner.request('thread/resume', { threadId, excludeTurns: true });
        });
        const root = new SharedCodexRoot(view.bootstrap, {
            directory: home, generation: randomUUID(), endpoint: await startServer(home, cwd, 'view'),
            attached: true, desktop: 'view', desktopWake: { check: async () => true, wake },
            settingsFor: () => undefined, create: async () => { throw new Error('Unexpected root creation'); }, end: async () => {}
        });
        onTestFinished(() => root.close(false));
        await root.prepare();
        await root.bind(threadId, {}, false);
        await root.activate();
        const [id] = Object.keys(view.state().requests ?? {});
        expect(view.state().requests?.[id]).toMatchObject({ tool: 'request_user_input', desktopAnswer: 'ready' });
        const questionItemId = JSON.stringify(['request_user_input_async', 'mock_q', 0]);
        const answers = { [questionItemId]: { answers: ['Blue'] } };
        const submit = view.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        const submittedAt = performance.now();
        await expect(submit({ id, answers })).resolves.toEqual({ ok: true, status: 'queued' });
        expect(view.state().requests?.[id]?.desktopAnswer).toBe('queued');
        expect(view.state().completedRequests?.[id]).toBeUndefined();
        expect(wake).toHaveBeenCalledOnce();
        expect(queued).toMatchObject([{ clientUserMessageId: id + ':answer',
            input: [{ type: 'text', text: expect.stringContaining('Blue') }] }]);
        await vi.waitFor(() => expect(completed).toMatchObject([
            { threadId, turn: { status: 'completed' } }, { threadId, turn: { status: 'completed' } }
        ]), { timeout: 15_000 });
        const turnId = record(record(completed[1]).turn).id;
        expect(turnId).not.toBe(record(record(completed[0]).turn).id);
        console.log('Isolated desktop answer to next action (ms)', Math.round(actionTime - submittedAt));
        expect(actions).toMatchObject([{ method: 'item/tool/call', params: { threadId, turnId,
            tool: 'select_color', arguments: { color: 'Blue' } } }]);
        await vi.waitFor(async () => {
            await root.pollDesktop();
            expect(view.state().completedRequests?.[id]).toMatchObject({ status: 'resolved', answers });
            expect(view.messages).toContainEqual(expect.objectContaining({ type: 'message', message: 'BLUE_BRANCH' }));
        }, { timeout: 10_000 });
        expect(view.state().requests?.[id]).toBeUndefined();
        await expect(submit({ id, answers })).rejects.toMatchObject({ code: 'permission_request_inactive' });
        expect(wake).toHaveBeenCalledOnce();
        expect(await queue()).toEqual([]);
        expect(record(await root.client.request('thread/loaded/list', {})).data).not.toContain(threadId);
    }, 60_000);
