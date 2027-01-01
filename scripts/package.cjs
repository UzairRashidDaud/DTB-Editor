const fs=require('node:fs');
const cp=require('node:child_process');
const path=require('node:path');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const {assertNative}=require('./binary-format.cjs');
const args=process.argv.slice(2);
const supported=['win32-x64','win32-arm64','linux-x64','linux-arm64','darwin-x64','darwin-arm64'];
const platform=process.platform+'-'+process.arch;
const universal=args.includes('--universal');
const targetIndex=args.indexOf('--target');
const target=targetIndex<0?platform:args[targetIndex+1];
const required=universal?supported:[target];
const sha256=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const upstreamTargets=[];
for(const t of required){
    if(!supported.includes(t))throw Error('Unsupported VSIX target: '+t);
    const suffix=t.startsWith('win32')?'.exe':'';
    for(const name of ['dtb-engine','dtc']){
        const binary=path.join(root,'bin',t,name+suffix);
        if(!fs.existsSync(binary)||fs.statSync(binary).size<1000)throw Error('Missing native binary: '+binary+' Run npm run build on the matching platform first.');
        assertNative(binary,t);
    }
    const dir=path.join(root,'bin',t);
    const info=JSON.parse(fs.readFileSync(path.join(dir,'dtc-build.json'),'utf8'));
    if(info.target!==t || info.binary!=='dtc'+suffix ||
       info.binarySha256!==sha256(path.join(dir,info.binary))) {
        throw Error('DTC provenance does not match staged executable for '+t);
    }
    if(info.mode==='upstream'){
        if(!/^[a-f0-9]{40}$/.test(info.commit) ||
           info.sourceArchive!=='dtc-source.tar.gz' ||
           info.sourceSha256!==sha256(path.join(dir,info.sourceArchive))) {
            throw Error('Invalid upstream DTC provenance/source archive for '+t);
        }
        if(process.env.DTC_COMMIT && info.commit!==process.env.DTC_COMMIT) throw Error('Unexpected DTC commit for '+t);
        upstreamTargets.push(t);
    } else if(info.mode!=='vendored' || process.env.DTC_COMMIT || process.env.DTC_UPSTREAM==='1') {
        throw Error('Expected upstream DTC, but staged compiler is not upstream for '+t);
    }
}
if(universal && upstreamTargets.length && upstreamTargets.length!==required.length) throw Error('Do not mix vendored and upstream compilers in a universal package.');
if(universal && upstreamTargets.length){
    const commits=new Set(required.map(t=>JSON.parse(fs.readFileSync(path.join(root,'bin',t,'dtc-build.json'),'utf8')).commit));
    if(commits.size!==1) throw Error('Universal package requires a single DTC commit across all platforms.');
}
const version=require('../package.json').version;
const output=path.join(root,'dtb-workbench-rust-'+(universal?'universal':target)+'-'+version+'.vsix');
const pkg=require.resolve('@vscode/vsce/package.json');
const cli=path.resolve(path.dirname(pkg),require(pkg).bin.vsce);
const command=['package','--no-dependencies','--allow-missing-repository','--out',output];
if(!universal)command.push('--target',target);
// Exclude other native binaries from a platform-specific package without removing staged files.
let backup;
if(!universal || upstreamTargets.length===required.length){
    backup=fs.readFileSync(path.join(root,'.vscodeignore'),'utf8');
    fs.writeFileSync(path.join(root,'.vscodeignore'),backup+'\n'+(!universal?supported.filter(t=>t!==target).map(t=>'bin/'+t+'/**').join('\n'):'')+
        (upstreamTargets.length===required.length?'\nvendor/dtc/**\nvendor/dtc-1.7.2.tar.xz\nvendor/dtc-workbench.patch':'')+'\n');
}
try{
    const r=cp.spawnSync(process.execPath,[cli,...command],{cwd:root,stdio:'inherit',windowsHide:true});
    if(r.error||r.status!==0)throw Error('VSIX packaging failed: '+(r.error||r.status));
}finally{if(backup!==undefined)fs.writeFileSync(path.join(root,'.vscodeignore'),backup);}
