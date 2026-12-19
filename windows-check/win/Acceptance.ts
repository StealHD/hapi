import {guide,copyBox,liveHome} from './common'
import {locateThread,conflictGuard} from './binding'
import {makeBridge} from './gate'
import QRCode from 'qrcode'
import {TunnelManager} from '../../hub/src/tunnel/tunnelManager'
import {resolveRelayAuthKey} from '../../hub/src/tunnel/relayAuth'
import {verifyRelay} from './relayCheck'
import {authorize,grant} from './approval'
import {supportsWindowsControl} from '../build-src/cli/src/member/windowsDesktop'
import {inspectWindowsPackage,launchWindowsDesktop} from '../build-src/cli/src/member/windowsDesktopLaunch'
import {APP_VERSION} from '../../shared/src/buildInfo'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { createServer } from 'node:net'
import { join, dirname, basename, relative, sep, isAbsolute } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, realpathSync, existsSync, rmSync, appendFileSync, statSync, utimesSync, lstatSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'

const win = process.platform === 'win32'
const args = process.argv.slice(2)
const sleep = (ms: number) => Bun.sleep(ms)
const labID = process.env.INKITE_LOCAL_LAB
if (win && process.env.HAPI_WIN_ANSWER_LAUNCH) {
    const checkGrant = () => authorize(process.env.HAPI_WIN_ANSWER_PROFILE??'',process.env.HAPI_WIN_ANSWER_BINARY??'',process.env.CODEX_HOME??'',process.env.HAPI_WIN_ANSWER_LAUNCH??'')
    checkGrant()
    process.env.HAPI_HOME=process.env.HAPI_WIN_ANSWER_PROFILE
    const {runWindowsDesktopAdapter}=await import('../build-src/cli/src/codex/shared/windowsDesktopAdapter')
    await runWindowsDesktopAdapter(args,checkGrant)
} else if (labID) {
    // Cosmetic and lifecycle wrapper only. Hub, application and worker come from the candidate checkout.
    const local = process.env.HAPI_API_URL ?? ''
    const root = process.env.INKITE_LOCAL_DIR ?? ''
    const ok = ['hub', 'runner', '__desktop-worker'].includes(args[0])
        && /^https?:\/\/127\.0\.0\.1:\d+$/.test(local)
        && process.env.HAPI_LISTEN_HOST === '127.0.0.1'
        && [join(root,'hub'),join(root,'.hapi-senmora')].includes(process.env.HAPI_HOME ?? '')
        && (args[0]==='hub' || !!process.env.INKITE_TEST_THREAD && !!process.env.CODEX_HOME)
        && readFileSync(join(root,'live'),'utf8') === labID
    if (!ok) throw new Error('Unexpected lab process')
    const role=args[0] === '__desktop-worker' ? 'worker' : args[0]
    const ticket=join(root,role+'-'+process.pid+'.active')
    if(existsSync(join(root,'stop-'+role))) process.exit(1)
    writeFileSync(ticket,labID,{flag:'wx',mode:0o600})
    process.once('exit',()=>{ try{rmSync(ticket,{force:true})}catch{} })
    let stopping=false
    const stop=()=>{
        if(stopping)return
        stopping=true
        // Notify the process's own HAPI shutdown handler, including the
        // worker's native stdio close. Never signal another installation.
        setTimeout(()=>process.exit(1),8000).unref()
        if(!process.emit('SIGTERM','SIGTERM'))process.exit(0)
    }
    setInterval(() => {
        try {
            if (existsSync(join(root,'stop-'+role)) || readFileSync(join(root,'live'),'utf8') !== labID
                || Date.now()-statSync(join(root,'live')).mtimeMs > 60000) stop()
        } catch { stop() }
    }, 300).unref()
    await import('../build-src/cli/src/bootstrap.ts')
} else if (process.env.INKITE_LAB_JOB) {
    const dir=process.env.INKITE_LAB_JOB
    const marker=process.env.INKITE_LAB_PROOF
    if(!marker || !isLabDirectory(dir) || readFileSync(join(dir,'.owner'),'utf8')!==marker) throw Error('Invalid test job')
    const summary=join(process.env.INKITE_LAB_REPORT_TEMP==='1'?dirname(dir):dirname(process.execPath),basename(dir)+'-result.txt')
    if(!lstatSync(summary).isFile()) throw Error('Missing test report')
    await runLab(dir,summary)
} else {
    console.error('请双击 Start.cmd 运行。');process.exitCode=1
}

function isLabDirectory(dir:string): boolean {
    return realpathSync(dir)===dir && !lstatSync(dir).isSymbolicLink()
        && /^HapiWinLab-[a-zA-Z0-9_-]+$/.test(basename(dir)) && realpathSync(tmpdir())===dirname(dir)
}

function findCodex(): string[] {
    if (!win) return ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex']
    const found = new Set<string>()
    const system = join(process.env.SystemRoot ?? 'C:\\Windows','System32')
    if (args.length) {
        if (args.length !== 1 || !/^[a-z]:\\.*\\codex\.exe$/i.test(args[0]) || !existsSync(args[0])) throw Error('请提供本机 codex.exe 的绝对路径。')
        return [realpathSync(args[0])]
    }
    const read = (tool: string, argv: string[]) => {
        try { return execFileSync(join(system,tool),argv,{cwd:system,timeout:10000,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim().split(/\r?\n/).filter(Boolean) }
        catch { return [] }
    }
    for (const directory of read('WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',
        '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Select-Object -ExpandProperty InstallLocation'])) {
        for (const rel of ['app/resources/codex.exe','app/resources/codex-cli/bin/codex.exe','app/resources/bin/codex.exe','resources/codex.exe']) found.add(join(directory,rel))
    }

    for (const dir of [process.env.APPDATA && join(process.env.APPDATA,'npm','node_modules','@openai','codex'),process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'Programs','Codex','resources')]) {
        if (!dir) continue
        found.add(join(dir,'codex.exe'))
        for(const root of [dir,join(dir,'node_modules/@openai/codex-win32-x64')])
            found.add(join(root,'vendor/x86_64-pc-windows-msvc/codex/codex.exe'))
    }
    return [...found].filter(f=>/^[a-z]:\\.*\\codex\.exe$/i.test(f) && existsSync(f))
}

async function runLab(dir:string,summary:string) {
    const mode=process.env.INKITE_ACCEPTANCE
    if(!win || !['fixture','phone','local','check'].includes(mode??''))throw Error('Unsupported mode')
    const fixture=mode==='fixture'
    const check=mode==='check'
    let bridge:any,tunnel:any, desktop:Promise<void>|undefined
    let stage='检查 Windows 和临时目录'
    let home=join(dir,'codex'),work=join(dir,'TestProject')
    const hub=join(dir,'hub'),runner=join(dir,'.hapi-senmora')
    const live=join(dir,'live'), marker=randomUUID()
    const log=(msg:string)=>{console.log(msg);appendFileSync(summary,msg+'\r\n')}
    const children=new Set<any>()
    let model:any
    let finished=false, stopRequested=false, connected=false, launchFailed=false
    let stopReason = ''
    const signalStop=(reason:string)=>{
        if(!stopReason){stopReason=reason;log('STOP_REQUEST reason='+reason)}
    }
    const forceOwnedChildren=()=>{
        for(const c of children)try{if(c.exitCode===null && c.signalCode===null)c.kill('SIGTERM')}catch{}
    }
    const ownDir=()=>realpathSync(dir)===dir && !lstatSync(dir).isSymbolicLink()
        && /^HapiWinLab-[a-zA-Z0-9_-]+$/.test(basename(dir))
        && realpathSync(tmpdir())===dirname(dir)
    const cleanup=async()=>{
        if(finished)return
        finished=true
        // No desktop streams or external processes are stopped by this child.
        console.log('正在退出本轮测试，等待临时进程释放文件…')
        // Let workers release their private app-server before Runner and Hub exit.
        let safe=false
        try{safe=ownDir() && readFileSync(live,'utf8')===marker}catch{}
        if(!safe){
            forceOwnedChildren()
            try{model?.stop(true)}catch{}
            log('CLEANUP INCOMPLETE  无法确认本轮目录，保留现场。')
            process.exitCode=2
            return
        }
        for(const role of ['worker','runner','hub']){
            try{
                writeFileSync(join(dir,'stop-'+role),marker,{flag:'wx',mode:0o600})
                const until=Date.now()+9000
                while(readdirSync(dir).some(f=>f.startsWith(role+'-')&&f.endsWith('.active')) && Date.now()<until) await sleep(200)
                log('STOP '+role+'  remainingTickets='+readdirSync(dir).filter(f=>f.startsWith(role+'-')&&f.endsWith('.active')).length)
            }catch{break}
        }
        try{rmSync(live,{force:true})}catch{}
        try{model?.stop(true)}catch{}
        const until=Date.now()+2500
        while(children.size && Date.now()<until)await sleep(100)
        if(children.size){forceOwnedChildren();await sleep(600)}
        log('SERVICES STOPPED  remainingChildren='+children.size+' activeTickets='+readdirSync(dir).filter(f=>f.endsWith('.active')).length)
    }
    process.once('exit',()=>{if(!finished){try{rmSync(live,{force:true})}catch{};forceOwnedChildren()}})
    for(const sig of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK']){
        try {process.on(sig,()=>{stopRequested=true;signalStop(sig)})}catch{}
    }
    const tempEnv:Record<string,string>={}
    for(const key of ['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','PATH','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','LANG','LC_ALL','OS','USERNAME','USER','ProgramData','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles']){
        if(process.env[key])tempEnv[key]=process.env[key]!
    }
    const child=(binary:string, argv:string[], env:Record<string,string>, rpc=false)=>{
        if(stopRequested)throw Error("本次测试已停止")
        const c=spawn(binary,argv,{cwd:join(dir,"TestProject"), env, windowsHide:true,stdio:[rpc?'pipe':'ignore','pipe','pipe']})
        children.add(c)
        c.on('exit',()=>children.delete(c))
        c.on('error',()=>children.delete(c))
        c.stderr?.resume()
        if(!rpc)c.stdout?.resume()
        return c
    }
    async function until<T>(label:string,fn:()=>Promise<T>,ms=30000){
        const end=Date.now()+ms
        while(Date.now()<end){
            if(stopRequested)throw Error("本次测试已停止")
            const result=await fn()
            if(result)return result
            await sleep(400)
        }
        throw Error(label+' 超时')
    }
    function rpc(binary:string){
        const c=child(binary,['app-server'],tempEnv,true)
        const pending=new Map<number,any>()
        let id=0
        const rejectAll=()=>{for(const p of pending.values())p.reject(Error('Codex 进程已退出'));pending.clear()}
        const write=(obj:any)=> c.stdin!.write(JSON.stringify(obj)+'\n')
        c.on('error',rejectAll);c.on('exit',rejectAll);c.stdin!.on('error',rejectAll)
        const output=createInterface({input:c.stdout!,crlfDelay:Infinity})
        const completed=new Set<string>()
        output.on('line',line=>{
            let m
            try{m=JSON.parse(line)}catch{return}
            if(m.method==='turn/completed' && m.params?.turn?.status==='completed')completed.add(m.params.threadId)
            if(m.method && m.id!=null){write({id:m.id,error:{code:-32601,message:'Unavailable in isolated test'}});return}
            if(m.id==null)return
            const p=pending.get(m.id)
            if(!p)return
            pending.delete(m.id)
            m.error?p.reject(Error(String(m.error.message))):p.resolve(m.result)
        })
        const request=async(method:string,params:any={})=>{
            const current=++id
            if(c.exitCode!==null || !c.stdin?.writable)throw Error('Codex 未就绪')
            let timer:any
            try{return await new Promise<any>((resolve,reject)=>{
                timer=setTimeout(()=>reject(Error(method+' 超时')),12000)
                pending.set(current,{resolve,reject})
                write({method,id:current,params})
            })}finally{clearTimeout(timer);pending.delete(current)}
        }
        return {request,completed,async init(){
            await request('initialize',{clientInfo:{name:'hapi',title:'HAPI',version:'1'},capabilities:{experimentalApi:true}})
            write({method:'initialized'})
        },async close(){
            if(c.exitCode!==null || c.signalCode!==null)return
            c.stdin!.end()
            await Promise.race([once(c,'exit').catch(()=>{}),sleep(2500)])
            if(c.exitCode===null && c.signalCode===null)c.kill('SIGTERM')
        }}
    }
    try {
        for(const d of [home,hub,runner,work,join(dir,'tmp'),join(dir,'local'),join(dir,'roaming')])mkdirSync(d)
        writeFileSync(live,marker,{mode:0o600})
        setInterval(()=>{if(!finished)try{
            if(existsSync(join(dir,'stop-session'))){stopRequested=true;signalStop("launcher");return}
            const now=new Date();utimesSync(live,now,now)
        }catch{stopRequested=true;signalStop("heartbeat_error")}},1500).unref()
        Object.assign(tempEnv,{HOME:dir,USERPROFILE:dir,LOCALAPPDATA:join(dir,'local'),APPDATA:join(dir,'roaming'),
            TEMP:join(dir,'tmp'),TMP:join(dir,'tmp'),TMPDIR:join(dir,'tmp'),CODEX_HOME:home,
            CODEX_APP_SERVER_USE_LOCAL_DAEMON:'0',NO_PROXY:'127.0.0.1,localhost',HAPI_DISABLE_VERSION_HANDOFF:'1',HAPI_CODEX_DESKTOP:'0'})
        log('Windows '+process.arch+' mode='+mode)
        const list=fixture ? findCodex() : [] as string[]
        if(fixture&&!list.length)throw Error('Windows Codex not found')
        if(!fixture){
            // Test the verified Store CLI with fresh paths before displaying the
            // close-desktop prompt. No login, thread, model, Hub or relay is needed.
            stage='查询商店身份和安装完整性'
            const installed=await inspectWindowsPackage().catch(error=>{
                if(error instanceof Error && /^[\u3400-\u9fff A-Za-z，。、]+$/.test(error.message))stage=error.message
                throw error
            })
            log('PREFLIGHT desktop='+installed.version+' running='+installed.running+' store=verified')
            stage='检查临时配置下的桌面内置 CLI'
            // A fresh installation ID belongs to this short-lived probe only.
            writeFileSync(join(home,'installation_id'),randomUUID(),{flag:'wx',mode:0o600})
            writeFileSync(join(home,'config.toml'),[
                'model_provider="compatibility"','cli_auth_credentials_store="file"',
                'check_for_update_on_startup=false','sandbox_mode="read-only"',
                '[model_providers.compatibility]','name="Offline check"','base_url="http://127.0.0.1:1/v1"',
                'wire_api="responses"','requires_openai_auth=false','supports_websockets=false',
                '[analytics]','enabled=false','[feedback]','enabled=false',''
            ].join('\n'),{flag:'wx',mode:0o600})
            const probe=rpc(installed.binary)
            try {
                await probe.init()
                stage='检查项目和会话读取能力'
                for(const [method,params] of [['project/list',{limit:1,sortKey:'position'}],['thread/list',{limit:1}]] as const){
                    if(!Array.isArray((await probe.request(method,params))?.data))throw Error('catalog')
                }
                stage='检查答题及队列能力'
                if(!await supportsWindowsControl(probe))throw Error('protocol')
            } finally {await probe.close()}
            if(check){
                log('PREFLIGHT READY desktop='+installed.version+' cli=verified')
                return
            }
            log('PREFLIGHT supported desktop='+installed.version+' cli=verified')
            stage='核实已选资料目录'
            home=liveHome()
            for(const k of ['HOME','USERPROFILE','LOCALAPPDATA','APPDATA','HOMEPATH','HOMEDRIVE','USERDOMAIN','SYSTEMDRIVE','ProgramData','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']){
                if(process.env[k])tempEnv[k]=process.env[k]!
            }
            tempEnv.CODEX_HOME=home
            stage='核实桌面身份及答题连接'
            guide(dir,stage,'<p>等待系统确认桌面程序、当前用户和答题连接。此时不用发送消息。</p>',true)
            const active=()=>!finished&&!stopRequested&&!existsSync(join(dir,'stop-session'))
            desktop=launchWindowsDesktop(runner,home,{
                active,
                plan:(binary,nonce)=>{
                    if(!active()||!ownDir()||readFileSync(live,'utf8')!==marker)throw Error('stopped')
                    if(binary!==installed.binary){
                        stage='准备期间商店安装已变化，未启动桌面'
                        throw Error('package changed')
                    }
                    grant(dir,home,binary,nonce)
                    list.push(binary)
                    log('DESKTOP package=verified')
                },
                waiting:()=>{
                    log('DESKTOP existing=preserved awaiting_normal_exit')
                    guide(dir,'等待原桌面正常退出','<p>已有桌面运行。请先保存工作，等已有任务完成后正常退出桌面。本程序不会关掉原进程，不影响正式 Runner。准备好后会自动继续。</p>',true)
                },
                ready:()=>{if(active()){
                    log('DESKTOP verified='+ (connected?'reconnect':'initial'))
                    connected=true
                }}
            }).then(()=>{
                if(active()){log('DESKTOP closed');stopRequested=true;signalStop('desktop_exit')}
            },()=>{
                if(active()){launchFailed=true;log('DESKTOP verification_failed no_forced_exit');if(connected){stopRequested=true;signalStop('desktop_unverified')}}
            })
            while(active()&&!connected&&!launchFailed)await sleep(100)
            if(!connected||!active()||list.length!==1)throw Error('desktop unavailable')
        }

        const seed='HAPI-'+randomBytes(6).toString('hex').toUpperCase()
        const initial=seed+' 这是一次手机接入测试。请只回复“接入成功”，不要调用工具，不要修改文件。'
        const since=Date.now()
        let codex='',owner:any
        if(fixture) {
                    let cardIssued=false
        let count=0
        model=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req:Request){
            if(!new URL(req.url).pathname.endsWith('/responses'))return new Response('local fixture',{status:404})
            const data=await req.json() as any
            const texts=(Array.isArray(data.input)?data.input:[]).filter((i:any)=>i.role==='user').flatMap((i:any)=>i.content?.map((c:any)=>c.text)??[])
            const last=String(texts.at(-1)??'')
            if(last.includes('send_user_message_question_reply'))appendFileSync(join(dir,'answer-events'),'1')
            appendFileSync(join(dir,'model-calls'), createHash('sha256').update(last).digest('hex')+'\n')
            if (last==='QA-A' || last==='QA-B') {
                writeFileSync(join(dir,last+'.started'),'1')
                const finish=Date.now()+45000
                while(!req.signal.aborted && !existsSync(join(dir,last+'.go')) && Date.now()<finish) await sleep(80)
            }
            const index=++count
            const usage={input_tokens:100*index,input_tokens_details:{cached_tokens:10*index},output_tokens:20*index,output_tokens_details:{reasoning_tokens:5*index},total_tokens:120*index}
            const id=randomUUID()
            appendFileSync(join(dir,'meter-probe'),JSON.stringify({index,model:data.model,effort:data.reasoning?.effort??null,tier:data.service_tier??null,usage})+'\n')
            const answer=!texts.includes(initial)?'上下文缺失':last==='手机复核'?seed:last===initial?'原始测试对话已经创建。':last.includes('send_user_message_question_reply')?'已收到这次问答的原生回执。': '已在原会话收到新消息。测试词为 '+seed
            let item:any={type:'message',role:'assistant',id:'msg_'+id,content:[{type:'output_text',text:answer}]}
            if(last.trim()==='卡片' && !cardIssued){
                cardIssued=true
                item={type:'function_call',call_id:'call_'+seed,name:'request_user_input_async',arguments:JSON.stringify({questions:[{title:'请选择一种颜色',options:['蓝色','绿色']}]})}
            }
            const sse=[{type:'response.created',response:{id}},{type:'response.output_item.done',item},{type:'response.completed',response:{id,usage}}]
            return new Response(sse.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}})
        }})
        writeFileSync(join(home,'config.toml'),[
            'model = "gpt-6.1-sol"','model_provider = "isolated_mock"','model_context_window = 100000','model_reasoning_effort = "medium"','cli_auth_credentials_store = "file"',
            'approval_policy = "on-request"','sandbox_mode = "read-only"','check_for_update_on_startup = false',
            '[features]','send_message_to_user_async = true','[model_providers.isolated_mock]','name = "Local Test"',
            'base_url = "http://127.0.0.1:'+model.port+'/v1"','wire_api = "responses"','requires_openai_auth = false',
            'supports_websockets = false','request_max_retries = 0','stream_max_retries = 0','[analytics]','enabled = false',
            '[feedback]','enabled = false','[projects.'+JSON.stringify(work)+']','trust_level = "trusted"',''
        ].join('\n'))

        }
        stage='识别桌面 Codex 与已选数据目录'
        for(const binary of list){
            try{
                const ver=execFileSync(binary,['--version'],{cwd:work,env:tempEnv,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','ignore']})
                if(!/codex-cli \d+/.test(ver)) continue
                owner=rpc(binary);await owner.init()
                const projects=await owner.request('project/list',{limit:1,sortKey:'position'})
                if(!Array.isArray(projects?.data))throw Error('project list')
                codex=binary
                log('Codex '+(ver.match(/\d+\.\d+\.\d+[^ \n\r]*/)?.[0]??'unknown'))
                break
            }catch{await owner?.close();owner=undefined}
        }
        if(!owner||!codex)throw Error('CLI not ready')
        stage='等待新建的专用测试对话'
        if(fixture){
            const create=async(path:string,name:string)=>{
                const projectId=(await owner.request('project/create',{name,roots:[{path}],idempotencyKey:randomUUID()})).project.id
                const t=(await owner.request('thread/start',{cwd:path,projectId,threadSource:'user'})).thread
                return {id:t.id,projectId}
            }
            const decoy=join(dir,'another')
            mkdirSync(decoy)
            const other=await create(decoy,'do not sync')
            await owner.request('turn/start',{threadId:other.id,input:[{type:'text',text:'unrelated'}]})
            await until('decoy',async()=>owner.completed.has(other.id))
            const current=await create(work,'QA')
            const sibling=(await owner.request('thread/start',{cwd:work,projectId:current.projectId,threadSource:'user'})).thread
            await owner.request('turn/start',{threadId:sibling.id,input:[{type:'text',text:'other thread'}]})
            await until('sibling',async()=>owner.completed.has(sibling.id))
            await owner.request('turn/start',{threadId:current.id,input:[{type:'text',text:initial}]})
            await until('test',async()=>owner.completed.has(current.id))
        } else {
            guide(dir,'答题连接已确认，请在新打开的桌面新建测试对话',
              '<article>在桌面 Codex 中选择一个<b>已登记、不含敏感资料的本地项目</b>，在项目根目录新建普通用户对话。用输入框发送下面整句一次，不要用自动建会话接口。不要用旧会话、临时对话或 WSL。<p>'+copyBox(initial)+'</p></article><p>请保持这个对话打开。本页会自动识别验收码，最多等待 10 分钟。若对话已创建，请不要重复发送。</p>',true)
            console.log('在 Windows 桌面 Codex 的专用测试项目中新建会话，发送下方整句。请保持该窗口打开。')
            console.log(initial)
        }
        const persistentConflict=conflictGuard()
        let conflict=false
        let lastRead=0,lastLog=0,polls=0,previous=''
        let selected:NonNullable<Awaited<ReturnType<typeof locateThread>>>
        const report=(state:string)=>{
            const now=Date.now()
            if(state===previous && now-lastLog<30000)return
            previous=state
            lastLog=now
            log('BIND elapsedMs='+(now-since)+' poll='+polls+' reason='+state)
        }
        if(!fixture)report('guide_ready')
        try {
            selected=await until('未找到指定原会话',async()=>{
                if(Date.now()-lastRead<2200)return false
                lastRead=Date.now()
                polls++
                const bound=await locateThread(owner,initial,since,report)
                if(!bound && persistentConflict(previous)){
                    conflict=true
                    stage='未能唯一核实本轮对话与目录，已安全停止'
                    throw Error('binding_conflict')
                }
                return bound
            },fixture?30000:600000) as typeof selected
        } catch(e) {
            log('BIND end='+(stopRequested?'stop_requested':conflict?'binding_conflict':'deadline')+' polls='+polls+' lastPollMs='+(lastRead-since)+' last='+previous)
            throw e
        } finally {
            await owner.close()
        }
        if(stopRequested)throw Error('stopped')
        const {threadId,projectId,root}=selected
        work=selected.work
        log('PASS 1/4  Selected one new native thread, matching first user input and project.')
        if(!fixture)guide(dir,'已识别验收对话','<p>正在启动独立 Hub、Web 和临时 Runner。请保持原会话打开。</p>',true)
        stage='启动仅限回环的 Hub'

        const sock=createServer()
        sock.listen(0,'127.0.0.1')
        await once(sock,'listening')
        const port=String((sock.address() as any).port)
        await new Promise<void>(r=>sock.close(()=>r()))
        const base='http://127.0.0.1:'+port
        const agentBase=base
        const key=randomBytes(24).toString('hex')
        const env={...tempEnv,INKITE_LOCAL_LAB:marker,INKITE_LOCAL_DIR:dir,
            HAPI_API_URL:base,HAPI_PUBLIC_URL:agentBase,HAPI_LISTEN_HOST:'127.0.0.1',HAPI_LISTEN_PORT:port,
            CORS_ORIGINS:base,HAPI_CODEX_APP_SERVER_BIN:codex,
            INKITE_TEST_PIN:selected.pin,INKITE_TEST_ROOT:root,INKITE_TEST_PROJECT:projectId,INKITE_TEST_BY_ROOT:selected.byRoot?"1":"0",INKITE_TEST_THREAD:threadId,INKITE_TEST_CWD:work,
            HAPI_WINDOWS_DESKTOP:'1', HAPI_HOSTNAME:'Win-Lab',HAPI_OWNER_KEY_HASH_ONLY:'1'}
        const server=child(process.execPath,['hub','--host','127.0.0.1','--port',port],{...env,CLI_API_TOKEN:key,HAPI_HOME:hub,DB_PATH:join(hub,'hapi.db')})
        const read=async(path:string,token?:string,payload?:unknown)=>{
            const r=await fetch(base+path,{method:payload===undefined?'GET':'POST',body:payload===undefined?undefined:JSON.stringify(payload),headers:{
                Origin:base,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})
            },redirect:'error',signal:AbortSignal.timeout(path==='/health'?2500:70000)})
            if(!r.ok)throw Error('HTTP '+r.status+' '+path.replace(/[0-9a-f-]{24,}/g,'…'))
            return await r.json() as any
        }
        await until('Hub',async()=>{
            if(server.exitCode!==null)throw Error('Hub 启动失败')
            if(!existsSync(join(hub,'hub-id.json')))return false
            const r=await read('/health').catch(()=>null)
            return r?.status==='ok' && r.hubId===JSON.parse(readFileSync(join(hub,'hub-id.json'),'utf8')).hubId
        })
        const html=await (await fetch(base+'/',{redirect:'error'})).text()
        if(!html.includes('/assets/index-'))throw Error('找不到内嵌 Web')
        const jwt=(await read('/api/auth',undefined,{accessToken:key})).token
        if(!jwt)throw Error('Hub 未通过本地身份校验')
        log('PASS 2/4  独立 Hub、Web 和本地登录通过。')
        stage='等待测试 Runner 与项目索引'
        writeFileSync(join(runner,'settings.json'),JSON.stringify({cliApiToken:key,apiUrl:agentBase}),{mode:0o600})
        const account=createHash('sha256').update(JSON.stringify([agentBase,key])).digest('hex')
        writeFileSync(join(runner,'project-sync.json'),JSON.stringify({account,directory:home}),{mode:0o600})
        let agent=child(process.execPath,['runner','start-sync','--workspace-root',root],{...env,HAPI_API_URL:agentBase,HAPI_HOME:runner,HAPI_SENMORA_CLIENT_TAG:'client-v0.0.1'})
        const session=await until('项目可见性或 Windows 接口核对',async()=>{
            if(agent.exitCode!==null)throw Error('独立 Runner 退出')
            const machines=(await read('/api/machines',jwt)).machines
            const rows=(await read('/api/sessions',jwt)).sessions
            if(machines.length>1 || rows.length>1)throw Error('意外的额外会话或设备，已停止。')
            if(machines.length!==1 || rows.length!==1)return false
            const m=machines[0], s=rows[0]
            if(!m.active || m.metadata?.projectIndexStatus?.state!=='ready')return false
            if(s.metadata?.machineId!==m.id || !s.metadata.codexDesktop?.projectIndex)throw Error('项目绑定不正确')
            if(win && !m.metadata.capabilities.includes('windows-codex-desktop-v1'))return false
            return s
        },60000)
        const url='/api/sessions/'+session.id
        const get=async()=> (await read(url,jwt)).session
        if((await get()).metadata.codexSessionId!==threadId)throw Error('原生 ID 不匹配')
        const history=await read(url+'/project-history',jwt)

        if(!history.messages.some((m:any)=>m.role==='user' && m.text.trim().startsWith(seed)))throw Error('history')
        log('PASS 3/4  Verified machine, restricted project and original conversation.')
        stage='配对与原会话回执'
        bridge=makeBridge(base,session.id,jwt,threadId)
        const localLink=bridge.invite()
        const relayExe=join(hub,'runtime',APP_VERSION,'tools','tunwg','tunwg.exe')
        const relayOK=existsSync(relayExe) && createHash('sha256').update(readFileSync(relayExe)).digest('hex')==='abb6538ee38a23353fe5e5a4ba74a9d597ef1ebacdbf147df2e19325ccb8c7e8'
        if(fixture){
            if(!relayOK)throw Error('relay runtime absent')
            await QRCode.toDataURL(localLink)
            log('CHECK QR generated, embedded relay executable verified (not started).')
            await checkBridge(bridge,read,session.id,threadId,seed,log)
            return
        }
        let phoneLink=''
        if(mode==='phone') {
            const systemVars=new Set(['SYSTEMROOT','COMSPEC','USERNAME','USERPROFILE','LOCALAPPDATA','TEMP','TMP','PATH','SYSTEMDRIVE','WINDIR','PATHEXT','PROGRAMDATA','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','APPDATA','PROGRAMFILES'])
            for(const k of Object.keys(process.env))if(!systemVars.has(k.toUpperCase()))delete process.env[k]
            guide(dir,'原会话已接入','<p>正在等待临时 HTTPS 地址和证书，最长约 90 秒。未就绪时可以留在本机验证。</p>',true)
            let guard:ReturnType<typeof setInterval>|undefined
            let cancelled=false,step='executable'
            try{
                if(!relayOK)throw Error('relay')
                process.env.HAPI_HOME=hub
                // The tunnel receives only clean system paths and per-test state.
                const apiDomain='relay.hapi.run'
                const file=join(dir,'relay.json')
                const open=async()=>{
                    step='relay_auth'
                    const authKey=await resolveRelayAuthKey(apiDomain,file)
                    if(finished || stopRequested || cancelled)throw Error('stopped')
                    step='relay_connect'
                    tunnel=new TunnelManager({localPort:bridge.server.port,enabled:true,apiDomain,authKey,useRelay:true})
                    const address=await tunnel.start()
                    step='relay_tls_and_page'
                    if(!address||!(await verifyRelay(address,bridge.marker,()=>{
                        if(cancelled||finished||stopRequested||!tunnel.isConnected())return false
                        if(tunnel.getTunnelUrl()!==address)throw Object.assign(Error('changed'),{code:'address_drift'})
                        return true
                    },log,Math.max(0,deadline-Date.now()-250))))throw Error('not reachable')
                    if(cancelled||stopRequested||!tunnel.isConnected()||address!==tunnel.getTunnelUrl())throw Error('stopped')
                    return address
                }
                // A pending Bun.sleep would keep the engine alive past supervisor shutdown.
                const deadline=Date.now()+90000
                const cutoff=new Promise<never>((_,reject)=>{
                    guard=setInterval(()=>{
                        if(stopRequested || Date.now()>=deadline){
                            cancelled=true
                            reject(Error('cancelled'))
                        }
                    },250)
                })
                const address=await Promise.race([open(),cutoff])
                if(stopRequested)throw Error('stopped')
                phoneLink=bridge.link(address)
                log('HTTPS relay reachable. No invitation was sent.')
            }catch{
                cancelled=true
                try{await tunnel?.stop()}catch{}
                if(stopRequested)throw Error('stopped')
                log('HTTPS unavailable. Only the local page is enabled. stage='+step)
            }finally{
                if(guard)clearInterval(guard)
            }
        }
        if(!fixture&&(!connected||stopRequested||launchFailed||!readdirSync(runner).some(x=>/^windows-answers-[0-9a-f]{64}\.json$/.test(x))))throw Error('desktop unavailable')
        const qr=phoneLink?await QRCode.toDataURL(phoneLink,{width:560,margin:3,errorCorrectionLevel:'M'}):''
        guide(dir,qr?'用手机扫码，继续原会话':'在本机验证原会话',
            (qr?'<article><b>手机连网后用系统相机扫码，Wi-Fi 或移动网络均可。</b><img alt="一次性配对码" src="'+qr+'">二维码仅限本人，10 分钟内有效、只用一次。不要截图分享。</article>':
                (mode==='phone'?'<article>临时 HTTPS 入口没有连通。本机收发仍可验证，手机网络尚未验证。</article>':''))+
            '<p><a target="_blank" rel="noreferrer" href="'+localLink+'">在本机浏览器打开测试会话</a></p>'+
            '<article><b>保持桌面 Codex 打开，在测试会话发送</b><p>'+copyBox('刚才第一条消息里的 HAPI 验收码是什么？只回复完整验收码，不要调用工具。')+
            '</p><p>核对回复是 <b>'+seed+'</b>，桌面原会话只出现一次。显示排队就等，不要重复发送。若需要在电脑上操作才继续，请记录这一点。</p>'+
            '<p>再发下句，若出现问答卡片，选绿色并提交一次。</p>'+copyBox('请用交互式提问工具让我从蓝色和绿色中选一个，收到回答后只回复我选的颜色。不要操作文件。')+
            '<p>观察答题后是否恢复浏览，查看模型、推理强度和 Token。若选择更改 Fast 或模型，只在这条测试对话更改，发一条短消息后重开核对。测试消息会消耗实际模型额度。</p></article>'+
            '<p>30 分钟后停止。真实对话将保留在桌面 Codex。如出现文件、命令授权或异常提示，请结束本轮测试。</p>')
        console.log('已就绪，请查看本机引导页。完成后正常退出本次协作桌面，测试会自动结束。')
        const deadline=Date.now()+1800000
        let samples=0,last='',answer=false,returned=false,context=false,checked=0,pending=false,finishedAt=0
        let newMessages=0,postCount=0
        const startCount=history.messages.length
        while(!stopRequested && Date.now()<deadline){
            if(!children.has(agent) || !children.has(server)) throw Error('local service exited')
            try{
                const current=await get()
                if(current.metadata?.codexSessionId!==threadId || current.metadata?.machineId!==session.metadata.machineId)throw Error('identity')
                const a=current.agentState??{}
                const active=current.active, displayMode=current.metadata?.codexDesktop?.mode
                const waiting=Object.keys(a.requests??{}).length
                pending ||=waiting>0
                const receipt=bridge.submitted.size>0 && [...bridge.submitted].every((id:string)=>{
                    const r=a.completedRequests?.[id]
                    return r?.tool==='request_user_input' && r.status==='resolved'
                })
                const phases=Object.values(a.requests??{}).map((r:any)=>r?.desktopAnswer)
                const answerPhase=['unconfirmed','queued','sending','ready'].find(x=>phases.includes(x))??'none'
                if(!receipt||waiting||postCount!==bridge.stats.answer){answer=false;returned=false;finishedAt=0;postCount=bridge.stats.answer}
                if(waiting||current.thinking||displayMode!=='view'||!active)returned=false
                if(receipt&&!waiting&&!answer){answer=true;finishedAt=Date.now()}
                if(answer&&!returned&&active&&displayMode==='view'&&!current.thinking&&!waiting){returned=true;log('OBSERVED return_to_view_ms='+String(Date.now()-finishedAt))}
                const state=JSON.stringify({mode:['queue','background','view'].includes(displayMode)?displayMode:'idle',active:!!active,thinking:!!current.thinking,
                    pending:waiting,answer,answerPhase,answerHttp:bridge.stats.answerHttp,answerState:bridge.stats.answerState,paired:bridge.stats.paired,sent:bridge.stats.send,answerPosts:bridge.stats.answer,settings:bridge.stats.settings,
                    modelReported:!!current.model,effortReported:!!current.modelReasoningEffort,fastReported:!!current.serviceTier,
                    turnUsage:!!a.codexTurnUsage,sessionUsage:typeof a.codexSessionTokens==='number'})
                if(state!==last){log('OBSERVED '+state);last=state}
                if(Date.now()-checked>=3500 && bridge.stats.send>0){
                    checked=Date.now()
                    const rows=(await read(url+'/project-history',jwt)).messages
                    newMessages=rows.filter((m:any)=>m.role==='user' && !m.text.trim().startsWith(seed)).length
                    if(!context && rows.slice(startCount).some((m:any)=>m.role==='assistant' && m.text.includes(seed))){
                        context=true;log('OBSERVED native context word returned')
                    }
                }
                samples++
            }catch(e:any){if(e?.message==='identity')throw e}
            await sleep(1200)
        }
        log('FINAL originalIdChecks='+samples+' inputRows='+newMessages+' context='+context+' pendingSeen='+pending+' answerReceipt='+answer+' returned='+returned)
        if(context&&answer&&returned&&(!launchFailed))log('OBSERVED primary checks complete. GUI and phone network need direct confirmation.')
        else log('PARTIAL unconfirmed items retained. No retry was sent.')
    }catch(e:any){
        log('FAIL  '+stage+(fixture?' '+String(e?.message).replace(/[a-zA-Z0-9_-]{24,}/g,'[id]').slice(0,140):''))
        if(check)log('PREFLIGHT BLOCKED '+stage)
        if(!check&&!fixture)guide(dir,'没有完成连接','<p>停止在「'+stage+'」。未通过校验时不会配对或自动重发。请保留已有程序和正式 Runner。</p>')
        process.exitCode=1
    }finally{
        if(desktop) {
            stopRequested=true
            if(ownDir())try{unlinkSync(join(dir,'desktop-grant.json'))}catch{}
        }
        bridge?.close()
        try{await tunnel?.stop()}catch{}
        await cleanup()
        if(desktop) await desktop
    }
}

async function checkBridge(bridge:any,read:any,id:string,threadId:string,seed:string,log:any) {
    const link=bridge.invite()
    const secret=new URL(link).hash.slice(1)
    const origin=bridge.local
    const claim=async()=>fetch(origin+'/claim',{method:'POST',headers:{Origin:origin},body:secret})
    const ticket=await claim()
    const cookie=(ticket.headers.get('set-cookie')||'').split(';')[0]
    const access=await ticket.json() as any
    if(!cookie||!access.token||access.route!=='/sessions/'+id||(await claim()).status!==403)throw Error('claim')
    const root='/api/sessions/'+id
    const at=async(path:string,body?:any,omit=false,foreign=false)=>{
        const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',
          Origin:foreign?'https://invalid.example':origin,...(omit?{}:{Cookie:cookie})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(45000)})
        return r
    }
    for(const res of [
        await at('/api/sessions',undefined,true),await at('/api/sessions/'+randomUUID()+'/messages',{text:'blocked'}),
        await at(root+'/messages',{text:'blocked',localId:randomUUID()},false,true),
        await at(root+'/messages',{text:'/new',localId:randomUUID()}),await at('/api/machines/other/spawn',{path:'blocked'}),
        await at(root+'/permissions/abc/approve',{}),await at(root+'/terminal',{}),await at(root+'/files'),
        await at(root+'/messages',{text:'late',localId:randomUUID(),scheduledAt:Date.now()+90000}),
        await at(root+'/permissions/'+encodeURIComponent('codex-async-question:'+JSON.stringify([randomUUID(),'bad']))+'/answer',{})]){
        if(res.status!==403)throw Error('unexpected authorization')
    }
    const call=async(path:string,body?:any)=>{
        const r=await at(path,body)
        if(!r.ok)throw Error('fixture '+r.status+' '+path.split('/').at(-1)?.slice(0,22))
        return await r.json() as any
    }
    const initial=await at(access.route)
    if(!initial.ok||!(await initial.text()).includes('/assets/index-'))throw Error('embedded assets')
    if(!(await call('/api/auth',{accessToken:access.token})).token)throw Error('auth')
    const rows=(await call('/api/sessions')).sessions
    const machines=(await call('/api/machines')).machines
    if(rows.length!==1 || rows[0].id!==id || machines.length!==1 ||
       machines[0].metadata.codexProjects.projects.length!==1)throw Error('scoping')
    log('GATE one-use pairing, scoped catalog, two unrelated conversations excluded and ten denials verified')
    await call(root+'/desktop/open',{})
    const msg='手机复核'
    await call(root+'/messages',{text:msg,localId:randomUUID(),deliveryMode:'queue'})
    const until=async (name:string,fn:()=>Promise<boolean>)=>{
        const until=Date.now()+60000
        while (Date.now()<until){
            if(await fn())return
            await Bun.sleep(500)
        }
        throw Error('timeout '+name)
    }
    const delivered=async()=>{
        const history=(await call(root+'/project-history')).messages
        const users=history.filter((m:any)=>m.role==='user'&&m.text===msg)
        return users.length===1 && history.at(-1)?.role==='assistant' && history.at(-1).text.includes(seed)
    }
    await until('ordinary delivery',delivered)
    await Bun.sleep(2000)
    await call(root+'/desktop/open',{})
    await call(root+'/messages',{text:'卡片',localId:randomUUID(),deliveryMode:'queue'})
    let request='',item=''
    await until('card',async()=>{
        const s=(await call(root)).session
        for(const [key,r] of Object.entries(s.agentState?.requests??{}) as any){
            if(r.desktopAnswer==='ready'){
                request=key;item=r.arguments.questions[0].id;return true
            }
        }
        return false
    })
    await call(root+'/permissions/'+encodeURIComponent(request)+'/answer',{answers:{[item]:{answers:['绿色']}}})
    await until('receipt',async()=>{
        const s=(await call(root)).session
        const h=(await call(root+'/project-history')).messages
        return s.metadata.codexSessionId===threadId && s.agentState?.completedRequests?.[request]?.status==='resolved'
            && h.filter((m:any)=>m.role==='user' && m.text.includes('绿色')).length===1
            && h.at(-1)?.role==='assistant' && h.at(-1)?.text.includes('原生回执')
    })
    log('PASS 4/4  Original thread, one continuation and one resolved native answer through the test bridge.')
}
