// Requires a graphical/Xvfb session and network for VS Code test download; no Docker.
const { runTests } = require('@vscode/test-electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dtb-workbench-vscode-'));
    try {
        await runTests({
            version:'1.90.2',
            extensionDevelopmentPath:path.resolve(__dirname,'..'),
            extensionTestsPath:path.join(__dirname,'vscode.integration.cjs'),
            launchArgs:[dir,'--disable-extensions','--skip-welcome','--skip-release-notes','--disable-workspace-trust','--user-data-dir',path.join(dir,'user-data')]
        });
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
