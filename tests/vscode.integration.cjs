const vscode=require('vscode');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {Engine,bundledDtc}=require('../out/engine');
const root=path.resolve(__dirname,'..');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn){for(let i=0;i<200;i++){const value=await fn();if(value)return value;await sleep(100);}throw Error('Timed out waiting for editable DTS editor');}
exports.run=async()=>{
    const folder=vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file=path.join(folder,'space in name.dtb');
    const engine=new Engine(root,()=>({backend:'bundled',executable:bundledDtc(root),timeoutSeconds:60}),console.log);
    await engine.prepare(false);
    await fs.copyFile(path.join(root,'examples','example.dtb'),file);
    const original=await fs.readFile(file);
    assert.ok(vscode.extensions.getExtension('SiliconBlade.dtb-editor'),'Required Silicon Blade extension must be installed');
    const settings=vscode.workspace.getConfiguration('dtbWorkbench');
    await settings.update('compilerBackend','bundled',vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('vscode.openWith',vscode.Uri.file(file),'dtbWorkbench.open');
    const editor=await waitFor(()=>vscode.window.activeTextEditor?.document.uri.scheme==='dtb-dts'&&vscode.window.activeTextEditor);
    const doc=editor.document;
    assert.match(doc.getText(),/Example virtual SoC/);
    await assert.rejects(fs.stat(file+'.bak'),{code:'ENOENT'});
    await editor.edit(b=>b.replace(new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),doc.getText().replace('Example virtual SoC','Native DTC updated')));
    assert.ok(doc.isDirty);assert.equal(await doc.save(),true);
    assert.match((await engine.open(file)).dts,/Native DTC updated/);
    assert.deepEqual(await fs.readFile(file+'.bak'),original);
    const valid=await fs.readFile(file);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await waitFor(async()=>{
        try { await fs.stat(file+'.bak'); return false; }
        catch(e){ if(e.code==='ENOENT')return true; throw e; }
    });
    assert.deepEqual(await fs.readFile(file),valid);
    console.log('Open -> save -> clean close removes session backup; original DTB retains edits.');
    await vscode.commands.executeCommand('vscode.openWith',vscode.Uri.file(file),'dtbWorkbench.open');
    const reopened=await waitFor(()=>vscode.window.activeTextEditor?.document.uri.scheme==='dtb-dts'&&vscode.window.activeTextEditor);
    await assert.rejects(vscode.workspace.fs.writeFile(reopened.document.uri,Buffer.from('/dts-v1/; / { invalid = ;')));
    assert.deepEqual(await fs.readFile(file),valid);
    console.log('Custom editor -> writable DTS -> Rust -> native DTC -> original DTB passed.');
};
