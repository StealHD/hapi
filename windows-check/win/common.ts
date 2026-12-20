import {existsSync,statSync,realpathSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

// Keep pairing links on the loopback-only guide page, out of diagnostic files.
export function guide(dir:string, stage:string, body:string, refresh=false) {
    const html='<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1">'+(refresh?'<meta http-equiv="refresh" content="6">':'')+
        '<title>Inkite · Windows 验收</title><style>body{margin:auto;max-width:684px;padding:36px 22px;background:#fafaf8;color:#171b24;font:16px/1.7 "Microsoft YaHei",sans-serif}h1{font-weight:650;line-height:1.35;font-size:28px}small{color:#126855;letter-spacing:1px}a,button{cursor:pointer;text-decoration:none;border:0;border-radius:9px;background:#145448;color:white;font:inherit;padding:8px 16px}article{padding:18px 20px;background:white;border-radius:14px;border:1px solid #e3e6e1}textarea{resize:none;background:#f4f6f4;border:1px solid #d4d9d5;font:15px/1.6 Consolas,"Microsoft YaHei",sans-serif;box-sizing:border-box;width:100%;padding:12px;border-radius:6px}img{display:block;width:248px;margin:8px auto;image-rendering:pixelated}p{margin:12px 0}b{font-weight:600}</style>'+
        '<small>INKITE  /  WINDOWS  ·  独立验收</small><h1>'+stage+'</h1>'+body+
        '<p>全程保持 Codex 打开。完成或取消时，在测试窗口按回车，等待临时服务清理。结果保存在程序旁的 Result 文本中。只分享结果文件，不转发本页、二维码或登录资料。</p>'
    writeFileSync(join(dir,'check-page.html'),html,{mode:0o600})
}
export function copyBox(value:string){
    return '<textarea readonly rows="3" onclick="this.select()">'+value+'</textarea><button onclick="navigator.clipboard.writeText(this.previousElementSibling.value).then(()=>this.textContent=\'已复制\').catch(()=>this.previousElementSibling.select())">复制这句话</button>'
}
const isDrive=(s:unknown):s is string=>typeof s==='string' && /^[a-z]:[\\/]/i.test(s)
export function liveHome(){
    const user=process.env.USERPROFILE
    if(!user||!isDrive(user))throw Error('profile')
    const setting=join(user,'.hapi-senmora','project-sync.json')
    const home=existsSync(setting)?JSON.parse(readFileSync(setting,'utf8')).directory:(process.env.INKITE_CODEX_PATH || join(user,'.codex'))
    if(!isDrive(home)||!existsSync(home)||!statSync(home).isDirectory())throw Error('home')
    return realpathSync(home)
}
