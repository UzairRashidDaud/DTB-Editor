// Build the vendored, standalone native C Device Tree Compiler.
// Python is a Meson build tool only; neither Python nor Meson ships as a runtime prerequisite.
const fs=require('node:fs');
const cp=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const platform=process.platform+'-'+process.arch;
const supported=new Set(['linux-x64','linux-arm64','win32-x64','win32-arm64','darwin-x64','darwin-arm64']);
if(!supported.has(platform))throw Error('Unsupported native build platform: '+platform);
const source=path.join(__dirname,'dtc');
const build=path.join(root,'build-dtc',platform);
const env={...process.env};
if(process.platform==='win32'&&!env.CC) {
    // Run with the MSYS2 UCRT64 or CLANGARM64 native toolchain on PATH.
    env.CC=process.arch==='arm64'?'clang':'gcc';
}
const meson=env.MESON||'meson';
function run(executable,args){
    const r=cp.spawnSync(executable,args,{cwd:root,env,stdio:'inherit',shell:false,windowsHide:true});
    if(r.error||r.status!==0)throw Error('Build failed: '+executable+' '+args.join(' ')+'\n'+(r.error||'Install the dependencies listed in README.md.'));
}
const config=['-Dbuildtype=release','-Ddefault_library=static','-Dprefer_static=true',
    '-Dtests=false','-Dtools=true','-Dyaml=disabled','-Dpython=disabled','-Dvalgrind=disabled','-Dwerror=false'];
// Static MinGW libraries eliminate MinGW runtime DLL dependencies. macOS
// cannot statically link its system libc; libfdt is still linked statically.
if(process.platform==='win32'||(process.platform==='linux'&&env.DTC_STATIC==='1'))config.push('-Dstatic-build=true');
else config.push('-Dstatic-build=false');
fs.mkdirSync(path.dirname(build),{recursive:true});
const configured=fs.existsSync(path.join(build,'meson-private','coredata.dat'));
run(meson,['setup',...(configured?['--reconfigure']:[]),build,source,...config]);
run(meson,['compile','-C',build,'dtc']);
const name=process.platform==='win32'?'dtc.exe':'dtc';
const staged=path.join(root,'bin',platform,name);
fs.mkdirSync(path.dirname(staged),{recursive:true});
fs.copyFileSync(path.join(build,name),staged);
if(process.platform!=='win32')fs.chmodSync(staged,0o755);
run(staged,['-v']);
console.log('Staged bundled DTC: '+staged);
