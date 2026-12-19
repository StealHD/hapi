import {tmpdir} from 'node:os'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { verifyRelay } from './relayCheck'

const marker = randomBytes(20).toString('hex')
const dir = mkdtempSync(join(tmpdir(), 'hapi-relay-check-'))
const tool = Bun.which('openssl')!
function certificate(name:string,san='IP:127.0.0.1') {
    const crt = join(dir, name + '.crt')
    const key = join(dir, name + '.key')
    const c = Bun.spawnSync([tool, 'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
        '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName='+san,'-keyout',key,'-out',crt],
        {env:{HOME:dir,PATH:'/usr/bin:/bin'},stdout:'ignore',stderr:'ignore'})
    if (c.exitCode !== 0) throw Error('loopback TLS fixture setup failed')
    return {crt, tls:{key:readFileSync(key),cert:readFileSync(crt)}}
}
let trusted: ReturnType<typeof certificate>
let other: ReturnType<typeof certificate>
let wrongHost: ReturnType<typeof certificate>
beforeAll(()=>{trusted=certificate('trusted');other=certificate('other');wrongHost=certificate('wrong-host','DNS:relaycheck.invalid')})
afterAll(()=>rmSync(dir,{recursive:true,force:true}))

// Only this subprocess trusts the disposable loopback certificate. No changes
// to trust settings in the parent, system, project or user configuration.
async function probe(response:(count:number)=>Response|Promise<Response>,opts:{untrusted?:boolean,wrongHost?:boolean,ms?:number,change?:string}={}) {
    let requests=0
    let valid=true
    const server=Bun.serve({hostname:'127.0.0.1',port:0,tls:(opts.wrongHost?wrongHost:opts.untrusted?other:trusted).tls,fetch(req){
        ++requests
        valid &&= req.method==='GET' && new URL(req.url).pathname==='/enter' && !new URL(req.url).search &&
            !req.headers.has('authorization') && !req.headers.has('cookie') && !req.headers.has('x-hapi-trial')
        return response(requests)
    }})
    try {
        const env={HOME:dir,PATH:'/usr/bin:/bin',NODE_EXTRA_CA_CERTS:(opts.wrongHost?wrongHost:trusted).crt,NO_PROXY:'127.0.0.1,localhost',
            TEST_BASE:'https://127.0.0.1:'+server.port,TEST_MARK:marker,TEST_MS:String(opts.ms??1200),CHANGE:opts.change??''}
        const source=[
            'import {verifyRelay} from "./relayCheck.ts"',
            'const lines=[];const start=performance.now()',
            'const active=()=>{if(!process.env.CHANGE || performance.now()-start<100)return true;',
            'if(process.env.CHANGE==="drift")throw Object.assign(Error("private-error"),{code:"address_drift"});return false}',
            'const ok=await verifyRelay(process.env.TEST_BASE,process.env.TEST_MARK,active,s=>lines.push(s),Number(process.env.TEST_MS))',
            'console.log(JSON.stringify({ok,lines,elapsed:performance.now()-start}))'
        ].join('\n')
        const proc=Bun.spawn([process.execPath,'--no-install','-e',source],{cwd:import.meta.dir,env,stdout:'pipe',stderr:'pipe'})
        const [code,text]=await Promise.all([proc.exited,new Response(proc.stdout).text(),new Response(proc.stderr).text()])
        expect(code).toBe(0)
        expect(valid).toBe(true)
        if(text.includes(marker) || text.includes('127.0.0.1') || text.includes('private-error')) throw Error('private diagnostic')
        return {...JSON.parse(text),requests}
    } finally { server.stop(true) }
}
const page=(text='单会话验收',value=marker)=>new Response(text,{headers:{'x-hapi-trial':value}})
test('trusted loopback HTTPS, one GET /enter, no credentials or marker sent',async()=>{
    const r=await probe(()=>page())
    expect(r.ok).toBe(true)
    expect(r.requests).toBe(1)
    expect(r.lines.at(-1)).toBe('RELAY result=ready attempts=1')
})
test('untrusted loopback certificate rejected before any HTTP request',async()=>{
    const r=await probe(()=>page(),{untrusted:true,ms:550})
    expect(r.ok).toBe(false)
    expect(r.requests).toBe(0)
    expect(r.lines.at(-1)).toContain('result=tls')
})
test('retry after HTTP 503, wrong trial, wrong body, then correct response',async()=>{
    const r=await probe(n=>n===1?new Response('not ready',{status:503}):n===2?page(undefined,'wrong'):n===3?page('wrong body'):page(),{ms:3700})
    expect(r.ok).toBe(true)
    expect(r.requests).toBe(4)
    expect(r.lines.filter((s:string)=>s.includes('reason=wrong_response'))).toHaveLength(3)
},6000)
test('wrong marker never succeeds',async()=>{
    const r=await probe(()=>page(undefined,'wrong'),{ms:470})
    expect(r.ok).toBe(false)
    expect(r.lines.at(-1)).toContain('result=wrong_response')
})
test('redirect cannot be followed, even on loopback',async()=>{
    const r=await probe(()=>new Response(null,{status:302,headers:{Location:'/other'}}))
    expect(r.ok).toBe(false)
    expect(r.lines.at(-1)).toContain('result=address_drift')
    expect(r.requests).toBe(1)
})
test('bound timeout applies to response body too',async()=>{
    const r=await probe(()=>new Response(new ReadableStream({start(){}}),{headers:{'x-hapi-trial':marker}}),{ms:260})
    expect(r.ok).toBe(false)
    expect(r.lines.at(-1)).toContain('result=timeout')
    expect(r.elapsed).toBeLessThan(900)
})
for (const change of ['cancel','drift']) test(change+' during outstanding probe',async()=>{
    const r=await probe(async()=>{await Bun.sleep(620);return page()},{change,ms:2000})
    expect(r.ok).toBe(false)
    expect(r.elapsed).toBeLessThan(550)
    expect(r.lines.at(-1)).toContain(change==='cancel'?'result=cancelled':'result=address_drift')
})
test('reject non-HTTPS, credentials, non-origin path, query and fragment without opening a connection',async()=>{
    for(const address of ['http://127.0.0.1','https://user@127.0.0.1','https://127.0.0.1/enter','https://127.0.0.1?x','https://127.0.0.1#x']){
        const lines:string[]=[]
        expect(await verifyRelay(address,marker,()=>true,s=>lines.push(s),200)).toBe(false)
        expect(lines).toEqual(['RELAY result=address_drift attempts=0'])
    }
})
test('closed loopback port classified as connection failure',async()=>{
    const s=Bun.serve({port:0,hostname:'127.0.0.1',fetch:()=>page()})
    const port=s.port
    s.stop(true)
    const lines:string[]=[]
    expect(await verifyRelay('https://127.0.0.1:'+port,marker,()=>true,s=>lines.push(s),200)).toBe(false)
    expect(lines.at(-1)).toContain('result=connection')
})
test('DNS error classification with synthetic exception, no DNS request',async()=>{
    const original=globalThis.fetch
    const lines:string[]=[]
    try{
        globalThis.fetch=(async()=>{throw Object.assign(new Error('private-error'),{code:'ENOTFOUND'})}) as unknown as typeof fetch
        expect(await verifyRelay('https://127.0.0.1',marker,()=>true,s=>lines.push(s),100)).toBe(false)
        expect(lines.at(-1)).toContain('result=dns')
        expect(lines.join(' ')).not.toContain('private-error')
    }finally{globalThis.fetch=original}
})

test('trusted chain but wrong hostname must fail before HTTP',async()=>{
    const r=await probe(()=>page(),{wrongHost:true,ms:400})
    expect(r.ok).toBe(false)
    expect(r.requests).toBe(0)
    expect(r.lines.at(-1)).toContain('result=tls')
})
test('oversized page never qualifies, even with the matching header and prefix',async()=>{
    const r=await probe(()=>page('单会话验收'+'x'.repeat(70_000)),{ms:450})
    expect(r.ok).toBe(false)
    expect(r.lines.at(-1)).toContain('result=wrong_response')
})
test('cancellation before any request',async()=>{
    const lines:string[]=[]
    expect(await verifyRelay('https://127.0.0.1',marker,()=>false,s=>lines.push(s),200)).toBe(false)
    expect(lines).toEqual(['RELAY result=cancelled attempts=0'])
})

test('real trial bridge through trusted HTTPS, scoped QR, claim once and block unrelated access',async()=>{
    const src=[
        'import { makeBridge } from "./gate.ts"; import {verifyRelay} from "./relayCheck.ts";',
        'import {randomUUID} from "node:crypto"; import QRCode from "../../hub/node_modules/qrcode";',
        'import {strict as assert} from "node:assert";',
        'const id=randomUUID();const bridge=makeBridge("http://127.0.0.1:1",id,"test.local.token",randomUUID());',
        'const srv=Bun.serve({hostname:"127.0.0.1",port:0,tls:{key:Bun.file(process.env.KEY),cert:Bun.file(process.env.CRT)},async fetch(req){const u=new URL(req.url);return fetch(bridge.local+u.pathname,{method:req.method,headers:req.headers,body:req.method==="POST"?await req.text():undefined,redirect:"error"})}});',
        'try{const origin="https://127.0.0.1:"+srv.port;const lines=[]; const check=(marker,ms)=>verifyRelay(origin,marker,()=>true,s=>lines.push(s),ms);',
        'assert.equal(await check("different",130),false);assert.equal(await check(bridge.marker,2000),true);',
        'const invite=bridge.link(origin), qr=await QRCode.toDataURL(invite);assert.ok(qr.startsWith("data:image/png;base64,"));',
        'const claim=()=>fetch(origin+"/claim",{method:"POST",headers:{Origin:origin},body:new URL(invite).hash.slice(1)});',
        'const ok=await claim();assert.equal(ok.status,200);assert.equal((await ok.json()).route,"/sessions/"+id);',
        'const cookie=ok.headers.get("set-cookie");assert.ok(cookie.includes("Secure")&&cookie.includes("HttpOnly"));',
        'assert.equal((await claim()).status,403);assert.equal(bridge.stats.paired,1);',
        'const other=await fetch(origin+"/api/sessions/"+randomUUID(),{headers:{Cookie:cookie.split(";")[0]}});assert.equal(other.status,403);',
        'assert.ok(!lines.join("").includes(bridge.marker));console.log("ok");}finally{srv.stop(true);bridge.close()}'
    ].join('\n')
    const proc=Bun.spawn([process.execPath,'--no-install','-e',src],{cwd:import.meta.dir,env:{HOME:dir,PATH:'/usr/bin:/bin',NODE_EXTRA_CA_CERTS:trusted.crt,KEY:join(dir,'trusted.key'),CRT:trusted.crt,NO_PROXY:'127.0.0.1,localhost'},stdout:'pipe',stderr:'pipe'})
    const [code,text]=await Promise.all([proc.exited,new Response(proc.stdout).text(),new Response(proc.stderr).text()])
    expect(code).toBe(0)
    expect(text.trim()).toBe('ok')
})
