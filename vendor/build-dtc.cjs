// Native DTC builder. CI selects a single upstream SHA for all runner jobs.
// The original vendored 1.7.2 source remains an explicit offline fallback.
const fs = require('node:fs');
const cp = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertNative } = require('../scripts/binary-format.cjs');
const root = path.resolve(__dirname, '..');
const platform = process.platform + '-' + process.arch;
const supported = new Set(['linux-x64','linux-arm64','win32-x64','win32-arm64','darwin-x64','darwin-arm64']);
if (!supported.has(platform)) throw Error('Unsupported native build platform: ' + platform);
const upstream = 'https://github.com/dgibson/dtc.git';
const env = {...process.env};
if (process.platform === 'win32' && !env.CC) env.CC = process.arch === 'arm64' ? 'clang' : 'gcc';
const meson = env.MESON || 'meson';
const work = path.join(root, 'build-dtc');
const staged = path.join(root, 'bin', platform);
const name = process.platform === 'win32' ? 'dtc.exe' : 'dtc';

function run(executable, args, capture = false, cwd = root) {
    const r = cp.spawnSync(executable, args, {cwd, env, encoding:'utf8', stdio: capture ? ['ignore','pipe','pipe'] : 'inherit', shell:false, windowsHide:true});
    if (r.error || r.status !== 0) {
        throw Error('Build command failed: ' + executable + ' ' + args.join(' ') + '\n' + (r.error || r.stderr || 'See command output above.'));
    }
    return capture ? r.stdout : undefined;
}
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function validSha(sha) {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('DTC_COMMIT must be a full 40-character lowercase Git SHA.');
    return sha;
}
function resolveMain() {
    const line = run('git', ['ls-remote','--exit-code',upstream,'refs/heads/main'],true).trim();
    return validSha(line.split(/\s+/)[0]);
}
function checkout(sha) {
    const source = path.join(work,'upstream',sha);
    fs.mkdirSync(source,{recursive:true});
    if (!fs.existsSync(path.join(source,'.git'))) run('git',['init',source]);
    // Reuse exact clean checkout if it exists; never silently build dirty sources.
    let current;
    try { current = run('git',['rev-parse','HEAD'],true,source).trim(); } catch { current = ''; }
    if (current !== sha) {
        run('git',['fetch','--depth=1','--no-tags',upstream,sha],false,source);
        run('git',['-c','core.autocrlf=false','checkout','--detach','FETCH_HEAD'],false,source);
    }
    if (run('git',['rev-parse','HEAD'],true,source).trim() !== sha ||
        run('git',['status','--porcelain','--untracked-files=all'],true,source).trim()) {
        throw Error('DTC source checkout is not clean or does not match ' + sha + '. Remove only ' + source + ' and retry.');
    }
    return source;
}

const useUpstream = Boolean(env.DTC_COMMIT) || env.DTC_UPSTREAM === '1';
const commit = useUpstream ? validSha(env.DTC_COMMIT || resolveMain()) : null;
const source = commit ? checkout(commit) : path.join(__dirname,'dtc');
const build = commit ? path.join(work,platform+'-upstream',commit) : path.join(work,platform);
const config = ['-Dbuildtype=release','-Ddefault_library=static','-Dprefer_static=true',
    '-Dtests=false','-Dtools=true','-Dyaml=disabled','-Dpython=disabled','-Dvalgrind=disabled','-Dwerror=false'];
// Older DTC has static-build; newer upstream uses Meson's default_library.
// Windows must not require MinGW runtime DLLs; macOS must use system libc.
const optionsFile = ['meson.options','meson_options.txt'].map(f => path.join(source,f)).find(f => fs.existsSync(f));
if (!optionsFile) throw Error('DTC Meson options file missing: ' + source);
const options = fs.readFileSync(optionsFile,'utf8');
const staticExe = process.platform === 'win32' || (process.platform === 'linux' && env.DTC_STATIC === '1');
if (/option\s*\(\s*['"]static-build['"]/.test(options)) {
    config.push('-Dstatic-build=' + staticExe);
} else if (staticExe) {
    config.push('-Dc_link_args=-static');
}
console.log('DTC source: ' + (commit ? upstream + '@' + commit : 'offline vendored release 1.7.2'));
fs.mkdirSync(path.dirname(build),{recursive:true});
const configured = fs.existsSync(path.join(build,'meson-private','coredata.dat'));
run(meson,['setup',...(configured?['--reconfigure']:[]),build,source,...config]);
run(meson,['compile','-C',build,'dtc']);
fs.mkdirSync(staged,{recursive:true});
const binary = path.join(staged,name);
fs.copyFileSync(path.join(build,name),binary);
if (process.platform !== 'win32') fs.chmodSync(binary,0o755);
assertNative(binary,platform);
const version = run(binary,['-v'],true).trim();
if (!/\bDTC\b/i.test(version)) throw Error('Unexpected DTC version output: ' + version);
// Archive exactly the source compiled, with the original license files. No .git
// directory or auth credentials enter the VSIX. Keep provenance beside the binary.
const archive = path.join(staged,'dtc-source.tar.gz');
const metadata = path.join(staged,'dtc-build.json');
fs.rmSync(metadata,{force:true});
fs.rmSync(archive,{force:true});
let sourceHash = null;
if (commit) {
    if (run('git',['status','--porcelain','--untracked-files=all'],true,source).trim()) {
        throw Error('DTC build changed tracked/untracked source files; refusing to package inaccurate source.');
    }
    run('git',['archive','--format=tar.gz','--prefix=dtc/','--output='+archive,commit],false,source);
    sourceHash = sha256(archive);
}
fs.writeFileSync(metadata,JSON.stringify({
    mode: commit ? 'upstream' : 'vendored',
    upstream, commit, target:platform, version,
    binary: name, binarySha256:sha256(binary),
    sourceArchive: commit ? 'dtc-source.tar.gz' : 'vendor/dtc-1.7.2.tar.xz',
    sourceSha256: sourceHash,
    mesonOptions: config
},null,2)+'\n');
console.log('Staged bundled DTC: ' + binary + ' (' + version + ')');
