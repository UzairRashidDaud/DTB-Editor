// Requires a graphical/Xvfb session and Marketplace/network access.
const { runTests, downloadAndUnzipVSCode, runVSCodeCommand } = require('@vscode/test-electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dtb-workbench-vscode-'));
    try {
        const version='stable';
        const userData=path.join(dir,'user-data');
        const extensions=path.join(dir,'extensions');
        const profile=['--user-data-dir='+userData,'--extensions-dir='+extensions];
        const vscodeExecutablePath=await downloadAndUnzipVSCode(version);
        // Development-host extensions aren't installed from VSIX. Install their
        // required Marketplace dependency into the same isolated test profile.
        const cliProfile=process.platform==='win32'
            ? ['--user-data-dir="'+userData+'"','--extensions-dir="'+extensions+'"']
            : profile;
        const result=await runVSCodeCommand([...cliProfile,'--install-extension','SiliconBlade.dtb-editor','--force'],{version});
        console.log(result.stdout);
        await runTests({
            vscodeExecutablePath,
            extensionDevelopmentPath:path.resolve(__dirname,'..'),
            extensionTestsPath:path.join(__dirname,'vscode.integration.cjs'),
            launchArgs:[dir,'--skip-welcome','--skip-release-notes','--disable-workspace-trust',...profile]
        });
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
