import { randomBytes } from 'node:crypto'
import { NativeReceipts } from './normalDesktop'

// Only makeBridge can transfer a live port from probe to paired mode.
const activate = Symbol('activate')
const freshMarker = () => randomBytes(24).toString('hex')
const probeHeaders = {
    'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store',
    'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
}

// No Hub, auth, invitation or user data exists at this stage. The socket stays
// open across the switch so the verified tunnel never points at a reused port.
export function preparePhonePort() {
    const marker = freshMarker()
    let probes = 0, closed = false
    let expectedHost = '', matched = false
    let bound: { handle:(req:Request)=>Promise<Response>, revoke:()=>void } | undefined
    const server = Bun.serve({
        hostname:'127.0.0.1', port:0, maxRequestBodySize:65536, idleTimeout:100,
        fetch(req): Response | Promise<Response> {
            if (!closed && expectedHost && req.method==='GET' && new URL(req.url).pathname==='/enter' &&
                req.headers.get('host')?.toLowerCase()===expectedHost) matched=true
            if (!closed && bound) return bound.handle(req)
            if (!closed && req.method === 'GET') {
                const url = new URL(req.url)
                if (url.pathname === '/enter' && !url.search) {
                    probes++
                    return new Response('<!doctype html><meta charset="utf-8"><p>单会话验收</p>', {
                        headers:{...probeHeaders, 'x-hapi-trial':marker}
                    })
                }
            }
            return new Response(null,{status:403,headers:probeHeaders})
        }
    })
    return {
        server, local:'http://127.0.0.1:'+server.port, marker,
        hits:()=>probes,
        expectHost(host:string){
            expectedHost=host.toLowerCase()
            matched=false
            return ()=>matched
        },
        [activate](handle:(req:Request)=>Promise<Response>, revoke:()=>void) {
            if (closed || bound) throw Error('Port unavailable')
            bound = {handle,revoke}
        },
        close() {
            if (closed) return
            closed = true
            bound?.revoke()
            bound = undefined
            void server.stop(true)
        }
    }
}

type Grant = { origin:string, expires:number }
type Pair = Grant & { access:string }

// A disposable browser bridge. The real local Hub and its CLI credentials
// are never published. Each browser gets a separate one-use invitation.
export function makeBridge(base:string, id:string, jwt:string, thread:string, port?:ReturnType<typeof preparePhonePort>) {
    if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)||!/^[a-f0-9-]{36}$/.test(id))throw Error('invalid fixture')
    const marker=freshMarker()
    const grants=new Map<string,Grant>(), paired=new Map<string,Pair>()
    let entries=0
    const appToken=jwt.split('.').slice(0,2).join('.')+'.trial'
    const root='/api/sessions/'+id
    const stats={paired:0,localClaims:0,relayClaims:0,send:0,answer:0,settings:0,stop:0,answerHttp:0,answerState:'none'}
    const receipts=new NativeReceipts(thread)
    let relay:string|undefined, closed=false
    const cookieName='trial_'+randomBytes(10).toString('hex')
    const page='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><h3>Windows · 单会话验收</h3><p>正在连接…</p><script>(async()=>{const key=location.hash.slice(1);history.replaceState(null,"","/enter");try{let r=await fetch("/claim",{method:"POST",headers:{"Content-Type":"text/plain"},body:key});if(!r.ok)throw 0;let v=await r.json();localStorage.setItem("hapi_hub_url",location.origin);localStorage.setItem("hapi_access_token::"+location.origin,v.token);localStorage.setItem("hapi-lang","zh-CN");location.replace(v.route)}catch{document.querySelector("p").textContent="本次邀请已使用或过期。请回到电脑查看当前结果。" }})()</script>'
    const security={
        'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    }
    const deny=()=>new Response('This test link is not authorized.',{status:403,headers:security})
    const json=(value:any,extra={})=>Response.json(value,{headers:{...security,...extra}})
    const urlFor=(route:string)=>base+route
    const call=async(route:string,method:string,body?:string,stream=false,signal?:AbortSignal)=>{
        const res=await fetch(urlFor(route),{method,body,headers:{'Content-Type':'application/json','Accept-Encoding':'identity',Origin:base,Authorization:'Bearer '+jwt},
            signal:stream?signal:AbortSignal.timeout(65000),redirect:'error'})
        const type=res.headers.get('Content-Type')||'application/octet-stream'
        return new Response(res.body,{status:res.status,headers:{...security,'Content-Type':type}})
    }
    const prepared=port ?? preparePhonePort()
    const {server,local}=prepared
    const localHost=new URL(local).host
    const pairedRequest=(req:Request, origin:string|null) => {
        const value=(req.headers.get('cookie')??'').split(/;\s*/).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)
        if(!value)return
        const pair=paired.get(value)
        if(!pair)return
        if(pair.expires<=Date.now()){paired.delete(value);return}
        // Same-origin navigations and static GETs normally omit Origin. In
        // their absence only the exact local or verified HTTPS Host qualifies.
        if(origin===null){
            const host=req.headers.get('host')?.toLowerCase()
            if(host===localHost)origin=local
            else if(relay && host===new URL(relay).host)origin=relay
        }
        if(pair.origin===origin && (origin===local || origin===relay))return pair
        return undefined
    }
    prepared[activate](async (req):Promise<Response>=>{
        try{
            const u=new URL(req.url)
            const p=u.pathname, method=req.method, origin=req.headers.get('origin')
            if (closed || method!=='GET' && method!=='POST' && method!=='PUT')return deny()
            if (origin===null ? method!=='GET' : origin!==local && origin!==relay)return deny()
            if (method==='GET' && p==='/enter' && !u.search){
                entries++
                return new Response(page,{headers:{...security,'x-hapi-trial':marker,'Content-Type':'text/html; charset=utf-8'}})
            }
            if (method==='POST' && p==='/claim'){
                const secret=await req.text()
                const grant=grants.get(secret)
                if(!grant || closed || grant.origin!==origin || grant.expires<=Date.now())return deny()
                grants.delete(secret)
                const cookie=randomBytes(32).toString('hex')
                const access=randomBytes(32).toString('hex')
                paired.set(cookie,{origin,access,expires:Date.now()+1800000})
                stats.paired++
                if(origin===local)stats.localClaims++
                else stats.relayClaims++
                return json({route:'/sessions/'+id,token:access},{'Set-Cookie':cookieName+'='+cookie+'; HttpOnly; Path=/; SameSite=Strict; Max-Age=1800'+(origin===relay?'; Secure':'')})
            }
            const pair=pairedRequest(req,origin)
            if (!pair)return deny()
            if (method==='POST' && p.startsWith(root+'/permissions/')){
                const m=/^[/]permissions[/]([^/]+)[/](answer|check-control)$/.exec(p.slice(root.length))
                if(!m) return deny()
                const request=decodeURIComponent(m[1])
                if(!request.startsWith('codex-async-question:'))return deny()
                const parts=JSON.parse(request.slice('codex-async-question:'.length))
                if(!Array.isArray(parts)||parts[0]!==thread)return deny()
                const reply=await req.text()
                const isAnswer=m[2]==='answer'
                if(isAnswer){stats.answer++;stats.answerHttp=0;stats.answerState='sending'}
                const response=await call(root+'/permissions/'+encodeURIComponent(request)+'/'+m[2],'POST',reply)
                if(isAnswer){
                    stats.answerHttp=response.status
                    const payload=await response.clone().json().catch(()=>null) as any
                    const value=payload?.status
                    if(response.ok && payload?.ok===true)receipts.track(request,reply)
                    stats.answerState=!response.ok?'rejected':['queued','sending','unconfirmed','resolved'].includes(value)?value:'unknown'
                }
                return response
            }
            if (p.includes('%') || p.includes('\\') || p.includes('//'))return deny()
            if(method==='POST' && p==='/api/auth'){
                const b=await req.json() as any
                if(b.accessToken!==pair.access)return deny()
                return json({token:appToken,user:{id:1,firstName:'Windows Test'}})
            }
            if(method==='GET' && (p==='/'||p==='/index.html'||p==='/sessions'||p==='/sessions/'+id))return call('/','GET')
            if(method==='GET' && (/^\/fonts\/[a-zA-Z0-9._-]+\.woff2$/.test(p)||/^\/assets\/[A-Za-z0-9._/-]+$/.test(p)||/^\/[A-Za-z0-9_-]+\.(?:svg|png|ico|webmanifest)$/.test(p)))return call(p,'GET')
            if(method==='GET' && p==='/sw.js')return new Response('/* temporary test, no offline cache */',{headers:{...security,'Content-Type':'text/javascript'}})
            if(method==='GET' && p==='/health')return json({status:'ok'})
            if(method==='POST' && p==='/api/visibility')return json({ok:true})
            if(method==='GET' && p==='/api/voice/backend')return json({backend:null,backends:[]})
            if(method==='GET' && p==='/api/voice/transcription/providers')return json({providers:[]})
            if(method==='GET' && p==='/api/usage/quotas')return json({machines:[]})
            if(method==='GET' && p==='/api/hub-settings')return json({followUpDefault:'queue',settings:{},sessionSummaryInChat:false})
            if(method==='GET' && p==='/api/features')return json({githubPrAwareness:{enabled:false,source:'default'},inputTranslation:{available:false}})
            if(method==='GET' && (p==='/api/sessions'||p==='/api/machines'))return call(p,'GET')
            if(method==='GET' && p==='/api/events'){
                u.searchParams.delete('token');u.searchParams.delete('accessToken')
                return call(p+u.search,'GET',undefined,true,req.signal)
            }
            if(method==='GET'&&/^\/api\/machines\/[0-9a-f-]{36}\/codex-models$/.test(p))return call(p+u.search,'GET')
            if(p!==root && !p.startsWith(root+'/'))return deny()
            const op=p.slice(root.length)
            if(method==='GET' && ['', '/project-history','/messages','/codex-models','/outline'].includes(op))return call(p+u.search,'GET')
            if(method==='GET' && ['/scratchlist','/skills','/slash-commands'].includes(op))return json({success:true,entries:[],skills:[],commands:[]})
            if(method==='PUT' && op==='/read-state')return call(p,'PUT',await req.text())
            if(method!=='POST')return deny()
            const b=JSON.parse((await req.text())||'{}')
            if (op==='/messages'){
                if(typeof b.text!=='string'||!b.text.trim()||b.text.length>2000||b.text.trim().startsWith('/')||b.scheduledAt!=null||b.attachments?.length||!b.localId)return deny()
                stats.send++
                return call(p,'POST',JSON.stringify({text:b.text,localId:b.localId,deliveryMode:b.deliveryMode??'queue',expectedTurnId:b.expectedTurnId}))
            }
            if(op==='/desktop/open'||op==='/messages/queued-state')return call(p,'POST',JSON.stringify(b))
            if(['/model','/model-reasoning-effort','/service-tier','/collaboration-mode'].includes(op)){
                stats.settings++;return call(p,'POST',JSON.stringify(b))
            }
            return deny()
        }catch{return new Response('Connection unavailable',{status:502,headers:security})}
    },()=>{closed=true;grants.clear();paired.clear()})
    const invite=(origin:string=local)=>{
        if(closed || (origin!==local && origin!==relay)) throw Error('invalid origin')
        const secret=randomBytes(32).toString('hex')
        grants.set(secret,{origin,expires:Date.now()+10*60000})
        return origin+'/enter#'+secret
    }
    return {server,stats,local,invite,receipts,marker,hits:()=>entries,expectHost:prepared.expectHost,link(url:string){
        const target=new URL(url)
        if(target.protocol!=='https:' || target.username || target.password || target.pathname!=='/' || target.search || target.hash) throw Error('HTTPS required')
        // Never resurrect a previous invitation when the tunnel rotates or
        // returns to a prior address. Existing same-origin cookies remain valid.
        for(const [key,grant] of grants)if(grant.origin===relay)grants.delete(key)
        if(relay!==target.origin){
            for(const [key,pair] of paired)if(pair.origin===relay)paired.delete(key)
        }
        relay=target.origin
        return invite(relay)
    },close:prepared.close}
}
