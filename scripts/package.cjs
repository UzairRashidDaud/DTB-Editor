const fs=require('node:fs');
const cp=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const {assertNative}=require('./binary-format.cjs');
const args=process.argv.slice(2);
const supported=['win32-x64','win32-arm64','linux-x64','linux-arm64','darwin-x64','darwin-arm64'];
const platform=process.platform+'-'+process.arch;
const universal=args.includes('--universal');
const targetIndex=args.indexOf('--target');
const target=targetIndex<0?platform:args[targetIndex+1];
const required=universal?supported:[target];
for(const t of required){
    if(!supported.includes(t))throw Error('Unsupported VSIX target: '+t);
    const suffix=t.startsWith('win32')?'.exe':'';
    for(const name of ['dtb-engine','dtc']){
        const binary=path.join(root,'bin',t,name+suffix);
        if(!fs.existsSync(binary)||fs.statSync(binary).size<1000)throw Error('Missing native binary: '+binary+' Run npm run build on the matching platform first.');
        assertNative(binary,t);
    }
}
const version=require('../package.json').version;
const output=path.join(root,'dtb-workbench-rust-'+(universal?'universal':target)+'-'+version+'.vsix');
const pkg=require.resolve('@vscode/vsce/package.json');
const cli=path.resolve(path.dirname(pkg),require(pkg).bin.vsce);
const command=['package','--no-dependencies','--allow-missing-repository','--out',output];
if(!universal)command.push('--target',target);
// Exclude other native binaries from a platform-specific package without removing staged files.
let backup;
if(!universal){
    backup=fs.readFileSync(path.join(root,'.vscodeignore'),'utf8');
    fs.writeFileSync(path.join(root,'.vscodeignore'),backup+'\n'+supported.filter(t=>t!==target).map(t=>'bin/'+t+'/**').join('\n')+'\n');
}
try{
    const r=cp.spawnSync(process.execPath,[cli,...command],{cwd:root,stdio:'inherit',windowsHide:true});
    if(r.error||r.status!==0)throw Error('VSIX packaging failed: '+(r.error||r.status));
}finally{if(backup!==undefined)fs.writeFileSync(path.join(root,'.vscodeignore'),backup);}
