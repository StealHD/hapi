import {expect,test} from 'bun:test'
import {checkPhoneNetwork} from './phoneCheck'
test('cancel before network and never print probe or device information',async()=>{
    const output:string[]=[]
    await expect(checkPhoneNetwork(AbortSignal.abort(),s=>output.push(s))).rejects.toThrow()
    expect(output).toEqual(['FIXED failure=https reason=cancel_or_timeout'])
})
test('wrong health page is rejected before websocket setup',async()=>{
    const original=globalThis.fetch,lines:string[]=[]
    try{
        let calls=0
        globalThis.fetch=(async(url:string,options:any)=>{
            expect(url).toBe('https://wincheck.senmora.top/_health')
            expect(options.credentials).toBe('omit')
            expect(options.redirect).toBe('error')
            expect(options.tls.rejectUnauthorized).toBe(true)
            calls++
            return new Response('irrelevant')
        }) as unknown as typeof fetch
        await expect(checkPhoneNetwork(new AbortController().signal,s=>lines.push(s))).rejects.toThrow()
        expect(calls).toBe(1)
        expect(lines).toEqual(['FIXED failure=https reason=unavailable'])
    }finally{globalThis.fetch=original}
})
