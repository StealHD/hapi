import {randomBytes} from 'node:crypto'

const publicHost='wincheck.senmora.top'
const checkBudget=15000
export async function checkPhoneNetwork(cancel:AbortSignal, log:(s:string)=>void) {
    let stage='https'
    const start=performance.now()
    const signal=AbortSignal.any([cancel,AbortSignal.timeout(checkBudget)])
    try {
        signal.throwIfAborted()
        const health=await fetch('https://'+publicHost+'/_health',{
            method:'GET',redirect:'error',credentials:'omit',signal,
            tls:{rejectUnauthorized:true},cache:'no-store'
        })
        if(health.status!==200 || (await health.text())!=='wincheck-v1')throw Error('invalid response')
        log('FIXED https=ready elapsed_ms='+Math.round(performance.now()-start))
        stage='websocket'
        const nonce=randomBytes(24).toString('hex')
        await new Promise<void>((resolve,reject)=>{
            const ws=new WebSocket('wss://'+publicHost+'/_probe',{tls:{rejectUnauthorized:true},perMessageDeflate:false})
            let done=false
            function finish(ok:boolean) {
                if(done)return
                done=true
                signal.removeEventListener('abort',fail)
                try{ws.close()}catch{}
                if(ok)resolve()
                else reject(Error('unavailable'))
            }
            const fail=()=>finish(false)
            signal.addEventListener('abort',fail,{once:true})
            if(signal.aborted){fail();return}
            ws.onopen=()=>{if(!done)ws.send(nonce)}
            ws.onmessage=e=>finish(e.data==='ok:'+nonce)
            ws.onerror=ws.onclose=fail
        })
        log('FIXED wss=ready elapsed_ms='+Math.round(performance.now()-start))
    }catch{
        log('FIXED failure='+stage+' reason='+(signal.aborted?'cancel_or_timeout':'unavailable'))
        throw Error('Phone check failed')
    }
}
