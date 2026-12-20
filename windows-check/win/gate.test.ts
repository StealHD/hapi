import { test, expect } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { makeBridge, preparePhonePort } from './gate'

// Only fake Origin/Host values refer to relay.invalid. Every network request is loopback.
const relay = 'https://relay.invalid'
const other = 'https://changed.invalid'
const id = randomUUID()
const thread = randomUUID()
const jwt = 'local.test.never-forward-this'
const hub = 'http://127.0.0.1:1'
const setup = () => makeBridge(hub, id, jwt, thread)
type Bridge = ReturnType<typeof setup>
const claim = (bridge: Bridge, link: string, origin?: string) =>
    fetch(bridge.local + '/claim', {method:'POST', headers: origin ? {Origin:origin} : {}, body:new URL(link).hash.slice(1)})
const issue = async (bridge: Bridge, link:string, origin:string) => {
    const response=await claim(bridge,link,origin)
    expect(response.status).toBe(200)
    const setCookie=response.headers.get('set-cookie')!
    expect(setCookie.includes('HttpOnly')).toBe(true)
    expect(setCookie.includes('SameSite=Strict')).toBe(true)
    expect(setCookie.includes('Secure')).toBe(origin!==bridge.local)
    const payload=await response.json() as {route:string,token:string}
    expect(payload.route).toBe('/sessions/'+id)
    return {cookie:setCookie.split(';')[0]!, token:payload.token}
}
const auth = async (b: Bridge, origin:string, cookie:string, accessToken:string) =>
    (await fetch(b.local+'/api/auth',{method:'POST',headers:{Origin:origin,Cookie:cookie},
        body:JSON.stringify({accessToken})})).status
const health = async (b: Bridge, cookie:string, headers:Record<string,string>={}) =>
    (await fetch(b.local+'/health',{headers:{...headers,Cookie:cookie}})).status

test('preflight port is loopback-only, static and denies everything except GET /enter', async()=>{
    const port=preparePhonePort()
    try {
        expect(new URL(port.local).hostname).toBe('127.0.0.1')
        const res=await fetch(port.local+'/enter',{headers:{Cookie:'ignore-me',Authorization:'ignore-me'}})
        expect(res.status).toBe(200)
        expect(res.headers.get('x-hapi-trial')===port.marker).toBe(true)
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(res.headers.has('set-cookie')).toBe(false)
        const html=await res.text()
        expect(html).toContain('单会话验收')
        expect(html).not.toMatch(/script|session|ignore-me|claim|location|token/i)
        for(const [method,p] of [['GET','/'],['GET','/enter?data=value'],['GET','/api/machines'],['GET','/api/sessions'],
            ['GET','/health'],['POST','/claim'],['POST','/enter'],['HEAD','/enter'],['OPTIONS','/enter'],['PUT','/enter']]){
            const denied=await fetch(port.local+p,{method})
            expect(denied.status).toBe(403)
            expect(denied.headers.has('x-hapi-trial')).toBe(false)
        }
        expect(port.hits()).toBe(1)
    } finally {port.close()}
})

test('same socket switches atomically, refreshes marker and keeps stage counters independent', async()=>{
    const port=preparePhonePort()
    try {
        const initial=await fetch(port.local+'/enter')
        await initial.text()
        const old=initial.headers.get('x-hapi-trial')
        const b=makeBridge(hub,id,jwt,thread,port)
        expect(b.server===port.server).toBe(true)
        expect(b.local).toBe(port.local)
        expect(b.marker!==old).toBe(true)
        expect(b.hits()).toBe(0)
        const res=await fetch(port.local+'/enter')
        expect(res.headers.get('x-hapi-trial')===b.marker).toBe(true)
        expect((await res.text()).includes('/claim')).toBe(true)
        await (await fetch(port.local+'/enter')).text()
        expect(port.hits()).toBe(1)
        expect(b.hits()).toBe(2)
        expect(b.stats.paired).toBe(0)
        expect((await claim(b,b.local+'/enter#'+old,b.local)).status).toBe(403)
        expect(()=>makeBridge(hub,id,jwt,thread,port)).toThrow('Port unavailable')
        const {cookie}=await issue(b,b.invite(),b.local)
        expect(await health(b,cookie)).toBe(200)
        b.close()
        expect(()=>b.invite()).toThrow()
        expect(()=>makeBridge(hub,id,jwt,thread,port)).toThrow('Port unavailable')
    } finally {port.close()}
})

test('claim requires the issuing origin, rejecting the wrong origin does not spend the invitation',async()=>{
    const b=setup()
    try {
        const localLink=b.invite()
        const relayLink=b.link(relay)
        for(const [link,origin] of [[localLink,relay],[relayLink,b.local],[localLink,other],[relayLink,other]] as const)
            expect((await claim(b,link,origin)).status).toBe(403)
        expect((await claim(b,localLink)).status).toBe(403)
        expect(b.stats.paired).toBe(0)
        const localTicket=await issue(b,localLink,b.local)
        const phoneTicket=await issue(b,relayLink,relay)
        expect((await claim(b,localLink,b.local)).status).toBe(403)
        expect((await claim(b,relayLink,relay)).status).toBe(403)
        expect([b.stats.paired,b.stats.localClaims,b.stats.relayClaims]).toEqual([2,1,1])
        expect(await auth(b,b.local,localTicket.cookie,localTicket.token)).toBe(200)
        expect(await auth(b,relay,phoneTicket.cookie,phoneTicket.token)).toBe(200)
        expect(await auth(b,relay,localTicket.cookie,localTicket.token)).toBe(403)
        expect(await auth(b,b.local,phoneTicket.cookie,phoneTicket.token)).toBe(403)
        expect(await auth(b,b.local,localTicket.cookie,phoneTicket.token)).toBe(403)
        expect(await auth(b,relay,phoneTicket.cookie,localTicket.token)).toBe(403)
        expect(await health(b,localTicket.cookie,{Origin:relay})).toBe(403)
        expect(await health(b,phoneTicket.cookie,{Origin:b.local})).toBe(403)
        expect(await health(b,phoneTicket.cookie,{Origin:relay})).toBe(200)
        expect(await health(b,localTicket.cookie)).toBe(200)
        expect(await health(b,phoneTicket.cookie)).toBe(403)
        expect(await health(b,localTicket.cookie,{Host:new URL(relay).host})).toBe(403)
        expect(await health(b,phoneTicket.cookie,{Host:new URL(relay).host})).toBe(200)
        expect(await health(b,phoneTicket.cookie,{'X-Forwarded-Host':new URL(relay).host})).toBe(403)
    } finally {b.close()}
})

test('rotating relay origin revokes previous invitations and cookies including after switching back',async()=>{
    const b=setup()
    try {
        const local=await issue(b,b.invite(),b.local)
        const old=await issue(b,b.link(relay),relay)
        const unused=b.invite(relay)
        const next=b.link(other)
        expect((await claim(b,unused,other)).status).toBe(403)
        expect(await health(b,old.cookie,{Origin:other})).toBe(403)
        const rotated=await issue(b,next,other)
        expect(await health(b,rotated.cookie,{Origin:other})).toBe(200)
        const returned=b.link(relay)
        expect((await claim(b,unused,relay)).status).toBe(403)
        expect(await health(b,old.cookie,{Origin:relay})).toBe(403)
        expect(await health(b,rotated.cookie,{Origin:other})).toBe(403)
        expect(await health(b,local.cookie)).toBe(200)
        await issue(b,returned,relay)
        expect([b.stats.paired,b.stats.localClaims,b.stats.relayClaims]).toEqual([4,1,3])
    } finally {b.close()}
})

test('same-origin new link retires previous unused code without losing current pairing',async()=>{
    const b=setup()
    try {
        const active=await issue(b,b.link(relay),relay)
        const stale=b.link(relay)
        const fresh=b.link(relay)
        expect((await claim(b,stale,relay)).status).toBe(403)
        expect(await health(b,active.cookie,{Origin:relay})).toBe(200)
        await issue(b,fresh,relay)
        expect(b.stats.relayClaims).toBe(2)
    } finally {b.close()}
})

test('concurrent claims consume a single invitation only once and never cross sessions',async()=>{
    const b=setup()
    try {
        const link=b.link(relay)
        const results=await Promise.all([claim(b,link,relay),claim(b,link,relay)])
        expect(results.map(r=>r.status).sort()).toEqual([200,403])
        const cookie=results.find(r=>r.ok)!.headers.get('set-cookie')!.split(';')[0]!
        expect([b.stats.paired,b.stats.localClaims,b.stats.relayClaims]).toEqual([1,0,1])
        const headers={Cookie:cookie,Origin:relay}
        expect((await fetch(b.local+'/api/sessions/'+randomUUID(),{headers})).status).toBe(403)
        expect((await fetch(b.local+'/api/sessions/'+id+'/terminal',{headers})).status).toBe(403)
        expect((await fetch(b.local+'/api/sessions/'+id+'/messages',{method:'POST',headers,body:'{"text":"/new","localId":"x"}'})).status).toBe(403)
        expect(b.stats.send).toBe(0)
    } finally {b.close()}
})

test('trusted HTTPS preserves the same port across activation and allows an origin-less mobile navigation',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'hapi-gate-'))
    const priv=join(dir,'key.pem'),pub=join(dir,'pub.pem')
    let key:Buffer,cert:Buffer
    try {
        const pair=Bun.spawnSync([Bun.which('openssl')!,'req','-x509','-newkey','rsa:2048','-nodes','-days','1',
            '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',priv,'-out',pub],
            {env:{HOME:dir,PATH:'/usr/bin:/bin'},stdout:'ignore',stderr:'ignore'})
        if(pair.exitCode!==0)throw Error('loopback certificate failed')
        key=readFileSync(priv)
        cert=readFileSync(pub)
    } finally {rmSync(dir,{recursive:true,force:true})}
    const port=preparePhonePort()
    const relayServer=Bun.serve({hostname:'127.0.0.1',port:0,tls:{key,cert},async fetch(req){
        return fetch(port.local+new URL(req.url).pathname,{method:req.method,headers:req.headers,
            body:req.method==='POST'?await req.text():undefined,redirect:'error'})
    }})
    try{
        const origin='https://127.0.0.1:'+relayServer.port
        const tls={ca:cert,rejectUnauthorized:true}
        const match=port.expectHost(new URL(origin).host)
        await fetch(port.local+'/enter')
        expect(match()).toBe(false)
        const probe=await fetch(origin+'/enter',{tls})
        expect(match()).toBe(true)
        expect(probe.headers.get('x-hapi-trial')===port.marker).toBe(true)
        expect((await probe.text()).includes('/claim')).toBe(false)
        const b=makeBridge(hub,id,jwt,thread,port)
        const active=b.expectHost(new URL(origin).host)
        expect(active()).toBe(false)
        const live=await fetch(origin+'/enter',{tls})
        expect(active()).toBe(true)
        expect(live.headers.get('x-hapi-trial')===b.marker).toBe(true)
        expect((await live.text()).includes('/claim')).toBe(true)
        const issued=b.link(origin)
        const ticket=await fetch(origin+'/claim',{tls,method:'POST',headers:{Origin:origin},body:new URL(issued).hash.slice(1)})
        expect(ticket.status).toBe(200)
        const cookie=ticket.headers.get('set-cookie')!.split(';')[0]!
        expect((await fetch(origin+'/health',{tls,headers:{Cookie:cookie}})).status).toBe(200)
        expect(await health(b,cookie)).toBe(403)
        expect([port.hits(),b.hits(),b.stats.relayClaims,b.stats.localClaims]).toEqual([2,1,1,0])
    }finally{
        relayServer.stop(true)
        port.close()
    }
})
