import { test, expect } from 'bun:test'
import { locateThread, conflictGuard } from './binding'
import { scopedCatalog, testThread, selectScope } from '../build-src/cli/src/member/acceptanceScope'


const initial = 'HAPI-0123456789AB 这是一次手机接入测试。请只回复“接入成功”，不要调用工具，不要修改文件。'
const stamp = Date.now()
const simulateDirectory = (path:string)=>({real:path,identity:'d1/f1'})
const thread = { id: 'ad155566-bbbb-4111-a111-232340123456', cwd: 'C:\\实验\\HAPI-Final-Test', threadSource: 'user',
    preview: initial, createdAt: Math.floor(stamp / 1000), source: 'vscode', projectId: null }
const project = {id: 'registered', roots: [{path: 'c:/实验/HAPI-Final-Test/'}]}
const first = { status: 'completed', items: [{type:'userMessage',content:[{type:'text', text:initial}]}] }

async function run(overrides: any = {}) {
    let state = ''
    const history: string[] = []
    const row = {...thread, ...overrides.thread}
    const result = await locateThread({ async request(method, params) {
        history.push(method)
        if (overrides.fail === method) throw Error('credential:hidden-value')
        switch (method) {
            case 'thread/list':
                return {data: overrides.threads ?? [row]}
            case 'thread/read':
                return {thread: {...row, ...overrides.header}}
            case 'thread/turns/list':
                return {data: overrides.turns ?? [first], nextCursor: overrides.turnCursor}
            case 'project/list':
                return params.cursor ? {data: overrides.extra, nextCursor: overrides.loop ? 'page' : null} :
                    {data: overrides.catalog ?? [project], nextCursor: overrides.extra ? 'page' : null}
            default: throw Error('other RPC')
        }
    }}, initial, stamp, (s) => {state=s}, overrides.resolve ?? simulateDirectory)
    for (const secret of [thread.id,'HAPI-','实验',project.id,'hidden-value']) expect(state).not.toContain(secret)
    return {result,reason:state.split(' ')[0],history}
}

test('manual vscode user, absent native ID, exact root on second page, mixed slash and case', async()=>{
    const r = await run({catalog: [],extra:[project]})
    expect(r.reason).toBe('matched_exact_root')
    expect(r.result).toMatchObject({byRoot:true,projectId:project.id,threadId:thread.id,work:thread.cwd,root:project.roots[0]!.path})
})
test('explicit project ID and child path stay scoped to the declared project',async()=>{
    expect((await run({thread:{projectId:project.id,cwd:thread.cwd+'\\child'}})).reason).toBe('matched_project_id')
})
test('a transient read failure or unfinished first turn cannot pair, later complete turn can',async()=>{
    for(const [failure,reason] of [['thread/list','list'],['thread/read','header'],['thread/turns/list','turns'],['project/list','catalog']]){
        const r=await run({fail:failure})
        expect(r.reason).toBe('unavailable_'+reason)
        expect(r.result).toBeUndefined()
    }
    expect((await run({turns:[{...first,status:'inProgress'}]})).reason).toBe('waiting_for_turn')
    expect((await run()).result?.byRoot).toBe(true)
})
const refused: [string, any, string][] = [
    ['early automation',{thread:{threadSource:'agent_created_thread'}},'non_user_or_child'],
    ['different source in header',{header:{threadSource:'agent_created_thread'}},'header_mismatch'],
    ['agent child',{thread:{parentThreadId:'other'}},'non_user_or_child'],
    ['attached session',{thread:{attachedToThreadId:'other'}},'non_user_or_child'],
    ['archived',{thread:{archived:true}},'non_user_or_child'],
    ['temporary',{thread:{ephemeral:true}},'non_user_or_child'],
    ['old',{thread:{createdAt:(stamp-10000)/1000}},'old_thread'],
    ['unrelated preview',{thread:{preview:'unrelated'}},'waiting_for_preview'],
    ['duplicate',{threads:[thread,{...thread,id:'second'}]},'ambiguous_threads'],
    ['header changed',{header:{id:'different'}},'header_mismatch'],
    ['header missing user',{thread:{threadSource:null}},'header_mismatch'],
    ['no registered root',{catalog:[]},'no_exact_root'],
    ['child cwd and missing ID',{thread:{cwd:thread.cwd+'\\child'}},'no_exact_root'],
    ['path prefix',{thread:{cwd:thread.cwd+'-2'}},'no_exact_root'],
    ['drive root',{thread:{cwd:'D:\\'}},'invalid_directory'],
    ['network path',{thread:{cwd:'\\\\server\\path'}},'invalid_directory'],
    ['traversal',{thread:{cwd:'C:\\test\\..\\other'}},'invalid_directory'],
    ['worktree',{thread:{cwd:'C:\\t\\.codex\\worktrees\\1234\\x'}},'invalid_directory'],
    ['different cwd in header',{header:{cwd:'C:\\Elsewhere'}},'invalid_directory'],
    ['junction',{resolve:()=> ({real:'D:\\unrelated',identity:'d2/f2'})},'directory_redirect'],
    ['case collision with distinct file IDs',{extra:[{id:'other',roots:[{path:thread.cwd}]}],resolve:(path:string)=>({real:path,identity:path})},'ambiguous_root'],
    ['duplicate catalog page',{extra:[project]},'invalid_project'],
    ['cursor cycle',{extra:[],loop:true},'invalid_cursor'],
    ['conflicting assigned project',{thread:{projectId:'other'}},'id_or_root_mismatch'],
    ['ID changed after list',{header:{projectId:'else'}},'project_changed'],
    ['matching ID, different cwd',{thread:{projectId:project.id,cwd:'C:\\other'}},'id_or_root_mismatch'],
    ['more than one turn',{turns:[first,first]},'extra_turns'],
    ['hidden turns',{turnCursor:'next'},'extra_turns'],
    ['failed turn',{turns:[{...first,status:'failed'}]},'turn_not_completed'],
    ['wrong first input',{turns:[{...first,items:[{type:'userMessage',content:[{type:'text',text:'HAPI-0123456789AB other'}]}]}]},'first_input_mismatch'],
    ['multiple user inputs',{turns:[{...first,items:[...first.items,...first.items]}]},'first_input_mismatch'],
    ['auto turn',{turns:[{...first,items:[{type:'functionCallOutput'},{type:'agentMessage'}]}]},'first_input_mismatch']
]
for(const [name,opts,expected] of refused) test('block '+name,async()=>{
    const r=await run(opts)
    expect(r.reason).toBe(expected)
    expect(r.result).toBeUndefined()
})
test('R2 report replay: 63 headers, one new user, duplicate project IDs and exact one path', async()=>{
    const all=[thread,...Array.from({length:62},(_,i)=>({...thread,preview:'unrelated '+i}))]
    const a={id:'A',roots:[{path:thread.cwd}]}, b={...a,id:'B'}
    const first=await run({threads:all,catalog:[a],extra:[b]})
    const second=await run({threads:all,catalog:[b,a]})
    expect(first.reason).toBe('matched_exact_root')
    expect(second.result).toEqual(first.result)
    expect(second.result?.projectId).toMatch(/^acceptance-[0-9a-f]{32}$/)
    expect(second.result?.byRoot).toBe(true)
    expect(second.result?.root).toBe(thread.cwd)
})
test('repetition inside a single project is deduplicated',async()=>{
    const r=await run({catalog:[{...project,roots:[...project.roots,...project.roots]}]})
    expect(r.result?.projectId).toBe(project.id)
    expect(r.result?.pin).toBe((await run()).result?.pin)
})
test('distinct IDs do not hide an explicit mismatch',async()=>{
    const extra=[{...project,id:'other'}]
    const r=await run({thread:{projectId:'other'},extra})
    expect(r.result?.projectId).toBe('other')
    expect(r.result?.byRoot).toBe(false)
    expect((await run({thread:{projectId:'removed'},extra})).result).toBeUndefined()
})
test('a repeated root cannot qualify a second thread',async()=>{
    const other={...thread,id:'aaaaaaaa-bbbb-4111-a111-232340123456'}
    const r=await run({threads:[thread,other],extra:[{...project,id:'other'}]})
    expect(r.reason).toBe('ambiguous_threads')
    expect(r.history).toEqual(['thread/list'])
})
test('same normalized path with unverifiable identity or redirected root is not equivalent',async()=>{
    const extra=[{id:'other',roots:[{path:thread.cwd}]}]
    expect((await run({extra,resolve:(path:string)=>({real:path,identity:''})})).reason).toBe('ambiguous_root')
    expect((await run({extra,resolve:(path:string)=>({real:path===thread.cwd?path:'E:\\else',identity:'a'})})).reason).toBe('directory_redirect')
    expect((await run({extra,resolve:()=>{throw Error('read failed')}})).reason).toBe('unavailable_directory')
})
test('identical directory strings need one verified lookup, not two project choices',async()=>{
    const a={id:'A',roots:[{path:thread.cwd}]}, b={...a,id:'B'}
    let reads=0
    const r=await run({catalog:[a,b],resolve:(path:string)=>{reads++;return {real:path,identity:''}}})
    expect(reads).toBe(1)
    expect(r.result?.projectId).toMatch(/^acceptance-/)
})
test('same name never merges two directories',async()=>{
    const a={id:'A',name:'same',roots:[{path:thread.cwd}]}, b={id:'B',name:'same',roots:[{path:'C:\\elsewhere'}]}
    expect((await run({catalog:[b,a]})).result?.projectId).toBe('A')
})
test('stop consecutive conflicts early while allowing native turn and index to settle',()=>{
    const check=conflictGuard()
    for(let i=0;i<10;i++)expect(check('turn_not_completed')).toBe(false)
    expect(check('ambiguous_root')).toBe(false)
    expect(check('ambiguous_root')).toBe(false)
    expect(check('waiting_for_turn')).toBe(false)
    expect(check('ambiguous_root')).toBe(false)
    expect(check('ambiguous_root')).toBe(false)
    expect(check('ambiguous_root')).toBe(true)
    for(let i=0;i<5;i++)expect(check('no_exact_root scanned=1')).toBe(false)
    expect(check('no_exact_root scanned=2')).toBe(true)
})
test('revalidate exact membership on every read or dispatch; protect original unassigned user thread',async()=>{
    const root=thread.cwd
    const a={id:'A',name:'privateA',roots:[root,'C:\\other']}, b={id:'B',name:'privateB',roots:[root]}
    const s=selectScope([a,b],root,undefined,simulateDirectory)
    if (!s.ok) throw Error('scope')
    const keys={INKITE_TEST_ROOT:root,INKITE_TEST_CWD:root,INKITE_TEST_THREAD:thread.id,INKITE_TEST_PROJECT:s.projectId,INKITE_TEST_BY_ROOT:'1',INKITE_TEST_PIN:s.pin}
    const prior=Object.keys(keys).map(key=>[key,process.env[key]] as const)
    try{
        Object.assign(process.env,keys)
        const original={id:thread.id,cwd:root}
        expect(testThread(original)).toBe(true)
        expect(testThread({...original,id:'other'})).toBe(false)
        expect(testThread({...original,projectId:a.id})).toBe(false)
        expect(testThread({...original,cwd:root+'/child'})).toBe(false)
        expect(await scopedCatalog([b,a],simulateDirectory)).toEqual([{id:s.projectId,name:'Windows 验收',roots:[root]}])
        await expect(scopedCatalog([a],simulateDirectory)).rejects.toThrow()
        await expect(scopedCatalog([a,b,{...a,id:'changed'}],simulateDirectory)).rejects.toThrow()
        await expect(scopedCatalog([{...a,id:'changed'},b],simulateDirectory)).rejects.toThrow()
        await expect(scopedCatalog([a,b],path=>({real:path,identity:'replaced'}))).rejects.toThrow()
        await expect(scopedCatalog([a,b],()=>({real:'C:\\else',identity:'d1/f1'}))).rejects.toThrow()
        process.env.INKITE_TEST_BY_ROOT='0'
        expect(testThread(original)).toBe(false)
        expect(testThread({...original,projectId:s.projectId})).toBe(true)
        await expect(scopedCatalog([a,b],simulateDirectory)).rejects.toThrow()
    }finally{
        for(const [key,v] of prior)if(v==null)delete process.env[key];else process.env[key]=v
    }
})
