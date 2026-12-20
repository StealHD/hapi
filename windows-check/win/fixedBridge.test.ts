import { afterEach, expect, test } from 'bun:test'
import { fixedBridgeLoopback, fixedBridge } from './fixedBridge'

const cleanups:Array<()=>unknown>=[]
afterEach(async()=>{while(cleanups.length)await cleanups.pop()!()})
const host='wincheck.senmora.top'
const origin='https://'+host
const token='e'.repeat(32)
const cookie='trial_'+'b'.repeat(20)+'='+'c'.repeat(64)
const wait = async (check:()=>boolean,ms=1800)=>{
    const by=performance.now()+ms
    while(!check()){if(performance.now()>by)throw Error('condition timeout');await Bun.sleep(5)}
}
type Frame = {id:number;t:string;status:number;headers:Record<string,string>;b:string}
type Hook = (req:Request)=>Response|Promise<Response>

function scenario(handle?:Hook,blocked=0) {
    const logs:string[]=[],requests:Request[]=[],frames:Frame[]=[]
    const state={marker:'secret-one',hits:0,host:'',expected:'',connections:0,apiOrigin:'',authorization:'',getCount:0,verifyMock:false,alter:''}
    const abort=new AbortController()
    const local=Bun.serve({
        hostname:'127.0.0.1',port:0,fetch(req){
            requests.push(req)
            if(new URL(req.url).pathname==='/enter'){
                state.hits++
                state.host=req.headers.get('host')??''
                return new Response('单会话验收',{headers:{'x-hapi-trial':state.marker}})
            }
            return handle?.(req)??new Response('ok')
        }
    })
    const page={
        local:'http://127.0.0.1:'+local.port,
        get marker(){return state.marker},
        hits:()=>state.hits,
        expectHost:(v:string)=>{state.expected=v;state.host='';return ()=>state.host===v}
    }
    let socket:Bun.ServerWebSocket<unknown>|undefined
    const ws=Bun.serve({
        hostname:'127.0.0.1',port:0,
        async fetch(req,server) {
            if(new URL(req.url).pathname==='/_desktop'){
                state.connections++
                state.apiOrigin=req.headers.get('origin')??''
                state.authorization=req.headers.get('authorization')??''
                if(blocked)return new Response(null,{status:blocked})
                if(server.upgrade(req))return
            }
            if(req.method==='GET'&&new URL(req.url).pathname==='/enter'&&socket){
                const id=++state.getCount
                if(state.verifyMock)return new Response('单会话验收',{headers:{'x-hapi-trial':state.marker}})
                socket.send(JSON.stringify({t:'req',id,method:'GET',path:'/enter',body:'',headers:{}}))
                await wait(()=>frames.some(x=>x.id===id&&x.t==='end'))
                const head=frames.find(x=>x.id===id&&x.t==='head')!
                const raw=Buffer.concat(frames.filter(x=>x.id===id&&x.t==='data').map(x=>Buffer.from(x.b,'base64')))
                if(state.alter==='marker')head.headers['x-hapi-trial']='stale-marker'
                return new Response(state.alter==='html'?'other site':raw,{status:head.status,headers:head.headers})
            }
            return new Response(null,{status:404})
        },
        websocket:{
            open(peer){socket=peer;socket.send('{"t":"ready"}')},
            message(peer,message){
                const frame=JSON.parse(String(message))
                if(frame.t==='ping')peer.send('{"t":"pong"}')
                else frames.push(frame)
            },
            close(){socket=undefined}
        }
    })
    const base='http://127.0.0.1:'+ws.port
    const client=fixedBridgeLoopback(token,s=>logs.push(s),abort.signal,base)
    cleanups.push(async()=>{await client.close();await ws.stop(true);await local.stop(true)})
    const send=(id:number,method='GET',path='/',headers:Record<string,string>={},body='')=>{
        socket!.send(JSON.stringify({id,t:'req',method,path,headers,body}))
    }
    const done=async(id:number)=>{
        await wait(()=>frames.some(f=>f.id===id&&(f.t==='end'||f.t==='error')))
        return frames.filter(f=>f.id===id)
    }
    return {state,logs,client,requests,page,frames,abort,send,done,
        cancel:(id:number)=>socket!.send(JSON.stringify({t:'cancel',id})),
        terminate:()=>socket!.close(1000),live:()=>!!socket}
}

test('one authenticated WS, same verified loopback port and rotating marker across both phases',async()=>{
    const t=scenario()
    expect(await t.client.verify(t.page,'network')).toBe(origin)
    expect(t.client.active(origin)).toBe(true)
    expect(t.client.active('http://'+host)).toBe(false)
    expect(t.state.apiOrigin).toBe('')
    expect(t.state.authorization).toBe('Bearer '+token)
    t.state.marker='secret-two'
    expect(await t.client.verify(t.page,'bound')).toBe(origin)
    expect(t.state.connections).toBe(1)
    expect(t.state.hits).toBe(2)
    expect(t.state.host).toBe(host)
    expect(t.logs.join('')).not.toMatch(/https?:|secret|Bearer|eeeeeee|127\.0\.0\.1/)
    await t.client.close();await t.client.close()
    expect(t.client.active(origin)).toBe(false)
    await wait(()=>!t.live())
})

test('the response alone cannot prove the public entry reached the local server',async()=>{
    const t=scenario()
    t.state.verifyMock=true
    expect(await t.client.verify(t.page,'network')).toBe('')
    expect(t.client.active(origin)).toBe(false)
    expect(t.state.hits).toBe(0)
})

test.each(['marker','html','host'])('a real round trip with the wrong %s is rejected',async alter=>{
    const t=scenario()
    t.state.alter=alter
    if(alter==='host')t.page.expectHost=()=>()=>false
    expect(await t.client.verify(t.page,'network')).toBe('')
    expect(t.state.hits).toBe(1)
    expect(t.client.active(origin)).toBe(false)
})

test('port change is rejected, connection loss never reconnects or replays',async()=>{
    const t=scenario()
    expect(await t.client.verify(t.page,'network')).toBe(origin)
    expect(await t.client.verify({...t.page,local:'http://127.0.0.1:1'},'bound')).toBe('')
    expect(t.client.active(origin)).toBe(false)
    const u=scenario()
    await u.client.verify(u.page,'network')
    u.terminate()
    await wait(()=>!u.client.active(origin))
    expect(await u.client.verify(u.page,'bound')).toBe('')
    expect(u.state.connections).toBe(1)
})

test('invalid endpoint and ticket fail before any external request',async()=>{
    const t=scenario()
    for(const url of ['http://localhost:80','http://127.0.0.1:70000','http://127.0.0.1:80/','https://example.test','http://127.0.0.1:81@elsewhere']){
        expect(()=>fixedBridgeLoopback(token,()=>{},t.abort.signal,url)).toThrow()
    }
    const client=fixedBridge('wrong',s=>t.logs.push(s),t.abort.signal)
    expect(await client.verify(t.page,'network')).toBe('')
    expect(client.reason()).toBe('auth')
    expect(t.state.connections).toBe(0)
})

test.each([401,403,409,410])('handshake failure %d uses only a static reason',async status=>{
    const t=scenario(undefined,status)
    expect(await t.client.verify(t.page,'network')).toBe('')
    expect(t.client.reason()).toBe(status===409?'occupied':status===410?'spent':'auth')
    expect(t.logs.join('')).not.toMatch(/https?:|secret|Bearer|eeeeeee|127\.0\.0\.1/)
})

test('forward UTF-8 once, preserve secure claim cookie, CSP and real Origin, strip credentials',async()=>{
    const content='{"回答":"绿色"}'
    let input=''
    const t=scenario(async req=>{
        input=await req.text()
        return Response.json({ok:true},{headers:{
            'set-cookie':cookie+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=1800',
            'content-security-policy':"connect-src 'self'",'x-private':'no'
        }})
    })
    await t.client.verify(t.page,'network')
    const h={origin,host,'content-type':'application/json',cookie:'other=session; '+cookie+'; untrusted=foo',authorization:'bad','x-forwarded-host':'elsewhere'}
    t.send(4,'POST','/claim',h,content);t.send(4,'POST','/claim',h,content)
    const frames=await t.done(4)
    expect(frames[0].headers['set-cookie']).toContain('Secure; HttpOnly; SameSite=Strict')
    expect(frames[0].headers['content-security-policy']).toBe("connect-src 'self'")
    expect(frames[0].headers['content-type']).toContain('application/json')
    expect(frames[0].headers['x-private']).toBeUndefined()
    t.send(4,'POST','/claim',h,content)
    await Bun.sleep(25)
    expect(t.requests).toHaveLength(2)
    expect(input).toBe(content)
    expect(t.requests[1].headers.get('host')).toBe(host)
    expect(t.requests[1].headers.get('origin')).toBe(origin)
    expect(t.requests[1].headers.get('cookie')).toBe(cookie)
    expect(t.requests[1].headers.get('authorization')).toBeNull()
    expect(t.requests[1].headers.get('x-forwarded-host')).toBeNull()
    t.send(5,'PUT','/api/sessions/example/read-state',{origin},content)
    expect((await t.done(5))[0].headers['set-cookie']).toBeUndefined()
    expect(t.requests[2].method).toBe('PUT')
})

test('forbid authority changes, fake origins, malformed paths and byte overflow',async()=>{
    const t=scenario()
    await t.client.verify(t.page,'network')
    t.send(4,'POST','/claim',{},'x')
    t.send(5,'GET','//elsewhere')
    t.send(6,'GET','/a/../other')
    t.send(7,'GET','/\\elsewhere')
    t.send(8,'GET','/enter',{origin:'null'})
    t.send(9,'POST','/claim',{origin:'https://elsewhere'})
    t.send(10,'POST','/claim',{origin},'绿'.repeat(22000))
    t.send(11,'GET','/x',{host:'localhost'})
    t.send(12,'DELETE','/x',{origin})
    t.send(13,'GET','/x',{},'unexpected')
    t.send(14,'GET','/x',{origin:'https://wincheck.senmora.top\r\n'})
    for(let i=4;i<=14;i++)expect((await t.done(i))[0].t).toBe('error')
    expect(t.requests).toHaveLength(1)
})

test('redirecting a write never follows or resends the request',async()=>{
    const t=scenario(()=>new Response(null,{status:307,headers:{location:'/next'}}))
    await t.client.verify(t.page,'network')
    t.send(4,'POST','/claim',{origin},'request')
    expect((await t.done(4))[0].t).toBe('error')
    await Bun.sleep(20)
    expect(t.requests).toHaveLength(2)
    expect(new URL(t.requests[1].url).pathname).toBe('/claim')
})

test('a socket loss during a write cancels transfer, without retry or reconnect',async()=>{
    let cancelled=false
    const t=scenario(req=>new Promise(resolve=>{
        req.signal.addEventListener('abort',()=>{
            cancelled=true
            resolve(new Response(null,{status:499}))
        },{once:true})
    }))
    await t.client.verify(t.page,'network')
    t.send(4,'POST','/claim',{origin},'request')
    await wait(()=>t.requests.length===2)
    t.terminate()
    await wait(()=>cancelled)
    await Bun.sleep(20)
    expect(t.requests).toHaveLength(2)
    expect(t.state.connections).toBe(1)
    expect(t.client.active(origin)).toBe(false)
})

test('binary chunks reassemble exactly and are bounded to 48 KiB',async()=>{
    const blob=Buffer.alloc(300000)
    for(let i=0;i<blob.length;i++)blob[i]=i%256
    const t=scenario(()=>new Response(blob,{headers:{'content-type':'application/octet-stream'}}))
    await t.client.verify(t.page,'network')
    t.send(7,'GET','/assets/a.wasm?version=2')
    const frames=await t.done(7)
    expect(t.requests[1].headers.get('origin')).toBeNull()
    expect(t.requests[1].url).toContain('?version=2')
    const data=frames.filter(x=>x.t==='data').map(x=>Buffer.from(x.b,'base64'))
    expect(data.every(chunk=>chunk.length<=48*1024)).toBe(true)
    expect(Buffer.compare(Buffer.concat(data),blob)).toBe(0)
})

test('SSE streams before termination, 32-request cap and cancellation',async()=>{
    let cancelled=0
    const t=scenario(()=>new Response(new ReadableStream({
        start(c){c.enqueue(new TextEncoder().encode('data: test\n\n'))},
        cancel(){cancelled++}
    }),{headers:{'content-type':'text/event-stream'}}))
    await t.client.verify(t.page,'network')
    for(let i=10;i<43;i++)t.send(i,'GET','/api/events?keep=1')
    expect((await t.done(42))[0].t).toBe('error')
    await wait(()=>t.frames.filter(x=>x.t==='data').length>=33)
    expect(t.frames.some(x=>x.id>=10&&x.t==='end')).toBe(false)
    t.cancel(10)
    await wait(()=>cancelled>=1)
    t.abort.abort()
    await wait(()=>cancelled===32)
    expect(t.client.active(origin)).toBe(false)
})
