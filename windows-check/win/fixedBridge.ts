const HOST = 'wincheck.senmora.top'
const ORIGIN = 'https://' + HOST
const limit = 64 * 1024
const chunk = 48 * 1024
const transferHeaders = [
    'content-type', 'cache-control', 'content-security-policy', 'referrer-policy',
    'x-content-type-options', 'x-hapi-trial', 'x-accel-buffering', 'vary', 'etag'
]
type Page = {local:string; marker:string; hits:()=>number; expectHost:(host:string)=>()=>boolean}
type Log = (message:string)=>void
type Frame = Record<string,unknown>

function loopback(url:string) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(url)
    return !!match && Number(match[1]) <= 65535
}

function incomingHeaders(raw:unknown, method:string) {
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) return
    const input = raw as Record<string,string>
    if (Object.entries(input).some(([k,v])=>!/^[a-z0-9-]+$/.test(k) || typeof v!=='string' || /[\r\n\0]/.test(v))) return
    if (input.host !== undefined && input.host.toLowerCase() !== HOST) return
    if (input.origin === undefined ? method !== 'GET' : input.origin !== ORIGIN) return
    // In particular, never promote a missing or different Origin to the trusted site.
    const headers = new Headers({host:HOST})
    for (const name of ['origin','content-type','accept','last-event-id']) {
        if (input[name] !== undefined) headers.set(name,input[name])
    }
    const cookies = (input.cookie ?? '').split(';').map(s=>s.trim())
        .filter(s=>/^trial_[A-Za-z0-9_-]+=[A-Za-z0-9._~-]+$/.test(s))
    if (cookies.length) headers.set('cookie',cookies.join('; '))
    return headers
}

function outgoingHeaders(res:Response, claim:boolean) {
    const out:Record<string,string> = {}
    for (const key of transferHeaders) {
        const value=res.headers.get(key)
        if (value !== null) out[key]=value
    }
    const cookie=res.headers.get('set-cookie')
    if (claim && cookie && /^trial_[a-zA-Z0-9_-]+=[a-zA-Z0-9._~-]+;/.test(cookie)
        && !/[\r\n,]|;\s*domain=/i.test(cookie)
        && ['secure','httponly','samesite=strict','path=/'].every(a=>cookie.toLowerCase().split(';').some(s=>s.trim()===a))) {
        out['set-cookie']=cookie
    }
    return out
}

function forwarder(local:string, ws:WebSocket, stop:AbortSignal) {
    const pending=new Map<number,AbortController>()
    // Never replay a request, even if an old frame is received after cancellation or completion.
    const seen=new Set<number>()
    function send(frame:Frame) {
        if (!stop.aborted && ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(frame))
    }
    async function transfer(id:number, message:Frame, controller:AbortController) {
        const {method,path,body}=message
        const headers = typeof method==='string' && incomingHeaders(message.headers,method)
        if (!headers || (method!=='GET' && method!=='POST' && method!=='PUT') ||
            typeof path!=='string' || !/^\/(?!\/)/.test(path) || /[\x00-\x20\x7f\\#]/.test(path) ||
            path.length>16384 || typeof body!=='string' || Buffer.byteLength(body)>limit || (method==='GET' && body!=='')) {
            throw Error('invalid request')
        }
        const target=new URL(local+path)
        if (target.origin!==local || target.pathname+target.search!==path) throw Error('invalid path')
        const stream=method==='GET' && target.pathname==='/api/events'
        const signal=stream ? controller.signal : AbortSignal.any([controller.signal,AbortSignal.timeout(75000)])
        // No ambient proxy, redirects or connection reuse for the private port. Never retry a write.
        const res=await fetch(target.href,{
            method,headers,body:method==='GET'?undefined:body,signal,
            proxy:'',redirect:'error',keepalive:false,credentials:'omit',cache:'no-store'
        })
        signal.throwIfAborted()
        send({t:'head',id,status:res.status,headers:outgoingHeaders(res,method==='POST' && target.pathname==='/claim')})
        const reader=res.body?.getReader()
        try {
            while (reader) {
                const {done,value}=await reader.read()
                if (done) break
                for (let start=0;start<value.byteLength;start+=chunk) {
                    const deadline=performance.now()+15000
                    while (ws.bufferedAmount>1024*1024) {
                        signal.throwIfAborted()
                        if (performance.now()>=deadline) throw Error('slow relay')
                        await Bun.sleep(15)
                    }
                    signal.throwIfAborted()
                    send({t:'data',id,b:Buffer.from(value.subarray(start,start+chunk)).toString('base64')})
                }
            }
            signal.throwIfAborted()
            send({t:'end',id})
        } finally {
            if (reader) void reader.cancel().catch(()=>{})
        }
    }
    const close=()=>{
        for (const controller of pending.values()) controller.abort()
        pending.clear()
        seen.clear()
    }
    stop.addEventListener('abort',close,{once:true})
    return (message:Frame)=>{
        const id=message.id
        if (typeof id!=='number' || !Number.isSafeInteger(id) || id<=0) return false
        if (message.t==='cancel') {
            pending.get(id)?.abort()
            return true
        }
        if (message.t!=='req') return false
        if (seen.has(id)) return true
        if (seen.size>=100000) return false
        seen.add(id)
        if (pending.size>=32) {
            send({t:'error',id})
            return true
        }
        const controller=new AbortController()
        pending.set(id,controller)
        void transfer(id,message,controller).catch(()=>{
            if (!controller.signal.aborted) {
                controller.abort()
                send({t:'error',id})
            }
        }).finally(()=>pending.delete(id))
        return true
    }
}

async function checkEntry(origin:string, marker:string, stop:AbortSignal) {
    const signal=AbortSignal.any([stop,AbortSignal.timeout(15000)])
    const res=await fetch(origin+'/enter',{
        method:'GET',signal,credentials:'omit',redirect:'error',cache:'no-store',
        headers:{'cache-control':'no-store',accept:'text/html'},tls:{rejectUnauthorized:true}
    })
    const reader=res.body?.getReader()
    try {
        if (!reader || res.status!==200 || res.url!==origin+'/enter' || res.redirected ||
            !marker || res.headers.get('x-hapi-trial')!==marker || Number(res.headers.get('content-length'))>limit) return false
        const decoder=new TextDecoder()
        let text='',size=0
        for (;;) {
            const {done,value}=await reader.read()
            if (done) return (text+decoder.decode()).includes('单会话验收')
            size+=value.byteLength
            if (size>limit) return false
            text+=decoder.decode(value,{stream:true})
        }
    } finally {
        if (reader) void reader.cancel().catch(()=>{})
    }
}

function connect(ticket:string, log:Log, signal:AbortSignal, endpoint:string) {
    let ws:WebSocket|undefined, timer:ReturnType<typeof setInterval>|undefined
    let reason='not_connected', local='', ready=false, verified=false, busy=false, bound=false
    const controller=new AbortController()
    let release=()=>{}
    const cancel=()=>close('cancelled')
    function close(code:string) {
        if (controller.signal.aborted) return
        reason=code
        verified=false
        clearInterval(timer)
        signal.removeEventListener('abort',cancel)
        controller.abort()
        release()
        try{ws?.terminate()}catch{}
        if (code!=='closed' && code!=='cancelled') log('FIXED failure='+code)
    }
    if (signal.aborted) cancel()
    else signal.addEventListener('abort',cancel,{once:true})
    function start() {
        if (!/^[0-9a-f]{32}$/.test(ticket)) {close('auth');return Promise.resolve()}
        reason='connection'
        const socket=ws=new WebSocket(endpoint.replace(/^http/,'ws')+'/_desktop',{
            headers:{Authorization:'Bearer '+ticket},tls:{rejectUnauthorized:true},perMessageDeflate:false
        })
        const handle=forwarder(local,socket,controller.signal)
        const started=performance.now()
        let lastPong=started
        return new Promise<void>(resolve=>{
            const timeout=setTimeout(()=>close('connect_timeout'),15000)
            release=()=>{clearTimeout(timeout);resolve()}
            socket.onerror=event=>{
                const message=String((event as ErrorEvent).message??'')
                close(/\b(?:401|403)\b/.test(message)?'auth':/\b409\b/.test(message)?'occupied':/\b410\b/.test(message)?'spent':'connection')
            }
            socket.onclose=event=>close([1008,4401,4403].includes(event.code)?'auth':'disconnected')
            socket.onmessage=event=>{
                if (controller.signal.aborted) return
                try {
                    if (typeof event.data!=='string' || event.data.length>512*1024) throw Error()
                    const m=JSON.parse(event.data) as Frame
                    if (m.t==='ready' && !ready) {
                        ready=true
                        release()
                        timer=setInterval(()=>{
                            if (performance.now()-lastPong>60000) return close('heartbeat_timeout')
                            if (socket.readyState!==WebSocket.OPEN) return close('disconnected')
                            socket.send('{"t":"ping"}')
                        },25000)
                    } else if (m.t==='pong' && ready) lastPong=performance.now()
                    else if (!ready || !handle(m)) close('protocol')
                } catch {close('protocol')}
            }
        })
    }
    const alive=()=>!controller.signal.aborted && !!ws && ready && ws.readyState===WebSocket.OPEN
    async function verify(page:Page, phase:'network'|'bound'):Promise<string> {
        if (controller.signal.aborted || busy) return ''
        if (!loopback(page.local) || (local && local!==page.local) || (phase==='bound' && !verified)
            || (phase==='network' && !!ws) || bound) {close('invalid_port_or_phase');return ''}
        busy=true
        verified=false
        try {
            local=page.local
            if (!ws) await start()
            if (!alive()) return ''
            reason='entry_check'
            const matched=page.expectHost(HOST)
            const before=page.hits()
            const entry=await checkEntry(endpoint,page.marker,controller.signal)
            const arrived=page.hits()>before, host=matched()
            log('FIXED phase='+phase+' entry='+entry+' arrived='+arrived+' host_match='+host)
            if (!entry || !arrived || !host || !alive()) {close(!host?'forwarded_host':'entry_check');return ''}
            verified=true
            bound=phase==='bound'
            reason='ready'
            return ORIGIN
        } catch {
            close(reason)
            return ''
        } finally {
            busy=false
        }
    }
    return {
        verify,
        active:(origin:string)=>verified && origin===ORIGIN && alive(),
        reason:()=>reason,
        close:async()=>close('closed')
    }
}

export function fixedBridge(ticket:string, log:Log, signal:AbortSignal) {
    return connect(ticket,log,signal,ORIGIN)
}

// Only a numeric local listener is allowed for an in-process integration test.
export function fixedBridgeLoopback(ticket:string, log:Log, signal:AbortSignal, local:string) {
    if (!loopback(local)) throw Error('Loopback test endpoint required')
    return connect(ticket,log,signal,local)
}
