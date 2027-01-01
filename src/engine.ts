import { spawn } from 'node:child_process';
import * as path from 'node:path';

export type CompilerBackend = "bundled" | "system" | "docker";
export interface CompilerSettings { backend:CompilerBackend; executable:string; dockerDir?:string; timeoutSeconds:number }
export interface Baseline { hash:string; target:string }
export interface OpenResult { dts:string; baseline:Baseline; diagnostics:string; mtime_ms:number }
// Rust issues this opaque receipt only if it created the backup.
export type BackupReceipt = Readonly<Record<string,unknown>>;
export interface SaveResult { baseline:Baseline; diagnostics:string; backup_receipt?:BackupReceipt|null }
export interface CleanupResult { removed:boolean; diagnostics:string }
export interface PrepareResult { diagnostics:string }

export class EngineFailure extends Error {
    constructor(readonly code:string, message:string, readonly diagnostics='') { super(message); this.name='EngineFailure'; }
}
const LIMIT=400*1024*1024;
const ARCHS=new Set(['x64','arm64']);
const PLATFORMS=new Set(['win32','linux','darwin']);
export function nativeExecutable(root:string):string {
    if(!ARCHS.has(process.arch)||!PLATFORMS.has(process.platform)) {
        throw new EngineFailure('unsupported_platform','This DTB Workbench build supports Windows, Linux and macOS on x64 or ARM64. Build a matching native engine from source.');
    }
    return path.join(root,'bin',process.platform+'-'+process.arch,process.platform==='win32'?'dtb-engine.exe':'dtb-engine');
}
export function bundledDtc(root:string):string {
    const dir=path.dirname(nativeExecutable(root));
    return path.join(dir,process.platform==='win32'?'dtc.exe':'dtc');
}
type Envelope<T>={ok:true;data:T}|{ok:false;error:{code:string;message:string;diagnostics:string}};
export async function request<T>(binary:string,body:unknown):Promise<T>{
    return new Promise((resolve,reject)=>{
        const input=Buffer.from(JSON.stringify(body),'utf8');
        if(input.length>LIMIT){ reject(new EngineFailure('input_limit','Request exceeds safety limit.'));return;}
        const child=spawn(binary,[],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
        let failure='',size=0,errSize=0;
        const stdout:Buffer[]=[],stderr:Buffer[]=[];
        const timer=setTimeout(()=>{failure='Native engine did not respond within 30 minutes.';child.kill();},30*60*1000);
        child.stdout.on('data',(b:Buffer)=>{size+=b.length;if(size>LIMIT){failure='Native engine output exceeds safety limit.';child.kill();}else stdout.push(b);});
        child.stderr.on('data',(b:Buffer)=>{const n=Math.max(0,1024*1024-errSize);if(n)stderr.push(b.subarray(0,n));errSize+=b.length;});
        child.stdin.on('error',()=>{});
        child.once('error',e=>{clearTimeout(timer);reject(new EngineFailure('engine_unavailable','Native Rust engine could not start: '+e.message+' Install the VSIX matching your extension host.'));});
        child.once('close',code=>{
            clearTimeout(timer);
            const err=Buffer.concat(stderr).toString('utf8');
            if(failure||code!==0){reject(new EngineFailure('transport',failure||'Native engine terminated ('+String(code)+').',err));return;}
            try{
                const result=JSON.parse(Buffer.concat(stdout).toString('utf8')) as Envelope<T>;
                if(result.ok===true)resolve(result.data);
                else if(result.ok===false&&result.error)reject(new EngineFailure(result.error.code,result.error.message,result.error.diagnostics));
                else reject(new EngineFailure('protocol','Invalid native engine response.',err));
            }catch(e){reject(new EngineFailure('protocol','Unable to decode native engine response: '+String(e),err));}
        });
        child.stdin.end(input);
    });
}
export class Engine {
    private readonly binary:string;
    constructor(root:string,private readonly settings:()=>CompilerSettings,private readonly log:(s:string)=>void){this.binary=nativeExecutable(root);}
    private async invoke<T extends {diagnostics:string}>(body:Record<string,unknown>):Promise<T>{
        try{const r=await request<T>(this.binary,{...body,compiler:this.settings()});if(r.diagnostics.trim())this.log(r.diagnostics);return r;}
        catch(e){if(e instanceof EngineFailure&&e.diagnostics.trim())this.log(e.diagnostics);throw e;}
    }
    open(source:string):Promise<OpenResult>{return this.invoke({op:'open',path:source});}
    save(source:string,expected:Baseline,dts:string,backup:boolean):Promise<SaveResult>{return this.invoke({op:'save',path:source,expected,dts,backup});}
    cleanupBackup(source:string,expected:Baseline,receipt:BackupReceipt):Promise<CleanupResult>{
        return request<CleanupResult>(this.binary,{op:'cleanup_backup',path:source,expected,receipt});
    }
    prepare(force:boolean):Promise<PrepareResult>{return this.invoke({op:'prepare',force});}
}

/** UI-layer cache only. All conversion, hashing, binary validation and writeback happen in Rust. */
export class DocumentSession {
    private queue:Promise<unknown>=Promise.resolve();
    private ownedBackup:BackupReceipt|undefined;
    private cleanupEligible=false;
    private editEpoch=0;
    private closing:Promise<boolean>|undefined;
    private constructor(readonly source:string,private readonly engine:Engine,private data:OpenResult){}
    static async open(source:string,engine:Engine){return new DocumentSession(source,engine,await engine.open(source));}
    get bytes(){return Buffer.from(this.data.dts,'utf8');}
    get baseline(){return this.data.baseline;}
    get mtime(){return this.data.mtime_ms;}
    get warnings(){return this.data.diagnostics;}
    // Dirty edits (including edits later discarded) must not cause backup removal.
    markEdited():void { this.editEpoch++; this.cleanupEligible=false; }
    save(content:Uint8Array,backup:boolean,expected:()=>Baseline,confirm:()=>Promise<boolean>,saved:(baseline:Baseline)=>void):Promise<{changed:boolean;warnings:string}>{
        if(this.closing)return Promise.reject(new EngineFailure('closed','The editable DTS has been closed.'));
        const epoch=this.editEpoch;
        const operation=this.queue.catch(()=>undefined).then(async()=>{
            const bytes=Buffer.from(content);
            if(bytes.equals(this.bytes))return {changed:false,warnings:''};
            // Keep any existing recovery backup if the next save is cancelled or fails.
            this.cleanupEligible=false;
            if(!await confirm())throw new EngineFailure('cancelled','Save cancelled; original DTB unchanged.');
            const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
            const r=await this.engine.save(this.source,expected(),text,backup);
            this.data={dts:text,baseline:r.baseline,diagnostics:r.diagnostics,mtime_ms:Math.max(Date.now(),this.data.mtime_ms+1)};
            if(r.backup_receipt)this.ownedBackup=r.backup_receipt;
            saved(r.baseline);
            this.cleanupEligible=epoch===this.editEpoch;
            return {changed:true,warnings:r.diagnostics};
        });
        this.queue=operation;
        return operation;
    }
    close(clean:boolean):Promise<boolean>{
        if(!this.closing){
            this.closing=this.queue.catch(()=>undefined).then(async()=>{
                if(!clean||!this.cleanupEligible||!this.ownedBackup)return false;
                return (await this.engine.cleanupBackup(this.source,this.baseline,this.ownedBackup)).removed;
            });
        }
        return this.closing;
    }
}
