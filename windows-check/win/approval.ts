import { dirname, join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { realpathSync, readFileSync, lstatSync, existsSync, writeFileSync, statSync } from 'node:fs'
import { isWindowsAdapterInvocation } from '../build-src/cli/src/member/windowsDesktopLaunch'

export function authorize(profile:string,binary:string,home:string,nonce:string) {
    const parent=dirname(profile)
    if(!/^[a-f0-9]{64}$/.test(nonce)||!/^HapiWinLab-[a-zA-Z0-9_-]+$/.test(basename(parent))||
       dirname(parent)!==realpathSync(tmpdir()) || !isWindowsAdapterInvocation(process.execPath,binary,profile,join(parent,'.hapi-senmora'),nonce)
       ||realpathSync(profile)!==profile || realpathSync(parent)!==parent || realpathSync(home)!==home)throw Error('无效验收目录')
    const live=join(parent,'live')
    const small=(key:string)=>{
        const file=join(parent,key), st=lstatSync(file)
        if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16384)throw Error('验收已停止')
        return readFileSync(file,'utf8')
    }
    const proof=JSON.parse(small('desktop-grant.json'))
    if(proof.home!==home||proof.exe!==process.execPath||proof.binary!==binary||proof.nonce!==nonce||
       proof.job!==small('.owner')||proof.live!==small('live')||existsSync(join(parent,'stop-session'))||
       Math.abs(Date.now()-statSync(live).mtimeMs)>60_000)throw Error('验收桌面连接已过期')
}
export function grant(dir:string,home:string,binary:string,nonce:string) {
    const data={home,binary,nonce,exe:process.execPath,job:readFileSync(join(dir,'.owner'),'utf8'),live:readFileSync(join(dir,'live'),'utf8')}
    writeFileSync(join(dir,'desktop-grant.json'),JSON.stringify(data),{mode:0o600,flag:'wx'})
}
