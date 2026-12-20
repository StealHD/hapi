import { randomBytes } from 'node:crypto'
import { NativeReceipts } from './normalDesktop'

// A disposable browser bridge. The real local Hub and its CLI credentials
// are never published. Each browser gets a separate one-use invitation.
export function makeBridge(base:string, id:string, jwt:string, thread:string) {
    if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)||!/^[a-f0-9-]{36}$/.test(id))throw Error('invalid fixture')
    const marker=randomBytes(24).toString('hex')
    const grants=new Map<string,number>(), paired=new Set<string>()
    const access=randomBytes(32).toString('hex')
    const appToken=jwt.split('.').slice(0,2).join('.')+'.trial'
    const root='/api/sessions/'+id
    const stats={paired:0,send:0,answer:0,settings:0,stop:0,answerHttp:0,answerState:'none'}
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
        const res=await fetch(urlFor(route),{method,body,headers:{'Content-Type':'application/json',Origin:base,Authorization:'Bearer '+jwt},
            signal:stream?signal:AbortSignal.timeout(65000),redirect:'error'})
        const type=res.headers.get('Content-Type')||'application/octet-stream'
        return new Response(res.body,{status:res.status,headers:{...security,'Content-Type':type}})
    }
    const pairedRequest=(req:Request)=> {
        const value=(req.headers.get('cookie')??'').split(/;\s*/).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)
        return !!value && paired.has(value)
    }
    const server=Bun.serve({hostname:'127.0.0.1',port:0,maxRequestBodySize:65536,idleTimeout:100,async fetch(req): Promise<Response> {
        try{
            const u=new URL(req.url)
            const p=u.pathname, method=req.method, origin=req.headers.get('origin')
            if (closed || method!=='GET' && method!=='POST' && method!=='PUT')return deny()
            if (method!=='GET' && origin!==local && (!relay||origin!==relay))return deny()
            if (origin && origin!==local && origin!==relay)return deny()
            if (method==='GET' && p==='/enter')return new Response(page,{headers:{...security,'x-hapi-trial':marker,'Content-Type':'text/html; charset=utf-8'}})
            if (method==='POST' && p==='/claim'){
                const secret=await req.text()
                const expires=grants.get(secret)
                if(!expires || expires<Date.now() || closed)return deny()
                grants.delete(secret)
                const cookie=randomBytes(32).toString('hex')
                paired.add(cookie);stats.paired++
                return json({route:'/sessions/'+id,token:access},{'Set-Cookie':cookieName+'='+cookie+'; HttpOnly; Path=/; SameSite=Strict; Max-Age=1800'+(origin===relay?'; Secure':'')})
            }
            if (!pairedRequest(req))return deny()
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
                if(b.accessToken!==access)return deny()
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
    }})
    const local:string='http://127.0.0.1:'+server.port
    const invite=(origin:string=local)=>{
        if(origin!==local && origin!==relay) throw Error('invalid origin')
        const secret=randomBytes(32).toString('hex')
        grants.set(secret,Date.now()+10*60000)
        return origin+'/enter#'+secret
    }
    return {server,stats,local,invite,receipts,marker,link(url:string){
        const target=new URL(url)
        if(target.protocol!=='https:' || target.username || target.password || target.pathname!=='/' || target.search || target.hash) throw Error('HTTPS required')
        relay=target.origin
        return invite(relay)
    },close(){closed=true;grants.clear();paired.clear();server.stop(true)}}
}
