import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DocumentSession, Engine, EngineFailure, bundledDtc, type CompilerBackend, type Baseline } from './engine';

const SCHEME = 'dtb-dts';
const VIEW = 'dtbWorkbench.open';
const LANGUAGE = 'dtb-workbench-dts';
const isDtb = (uri: vscode.Uri) => uri.scheme === 'file' && /\.dtb$/i.test(uri.path);
const isVirtual = (uri: vscode.Uri) => uri.scheme === SCHEME && /\.dtb\.dts$/i.test(uri.path);
function origin(uri: vscode.Uri): vscode.Uri {
    if (!isVirtual(uri)) throw vscode.FileSystemError.FileNotFound(uri);
    return uri.with({scheme:'file', path:uri.path.slice(0,-4), query:'', fragment:''});
}
function mapped(source: vscode.Uri): vscode.Uri {
    if (!isDtb(source)) throw new Error('Select a local .dtb file.');
    return source.with({scheme:SCHEME, path:source.path + '.dts', query:randomUUID(), fragment:''});
}
function message(error: unknown): string {
    if (error instanceof EngineFailure) {
        const detail = error.diagnostics.trim().split('\n').filter(Boolean).slice(0,3).join('\n');
        return error.message + (detail ? '\n' + detail : '');
    }
    return error instanceof Error ? error.message : String(error);
}
function config() { return vscode.workspace.getConfiguration('dtbWorkbench'); }
function trusted() { if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before running the device tree compiler.'); }

interface Entry { session: DocumentSession; expected: Baseline }

class DtsProvider implements vscode.FileSystemProvider, vscode.Disposable {
    private readonly entries = new Map<string, Promise<Entry>>();
    private readonly events = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    private readonly saving = new Map<string,number>();
    private readonly reloading = new Set<string>();
    readonly onDidChangeFile = this.events.event;
    constructor(private readonly engine: Engine, private readonly state: vscode.Memento,
        private readonly output: vscode.OutputChannel, private readonly diagnostics: vscode.DiagnosticCollection) {}
    private key(uri: vscode.Uri) { return 'dtbWorkbench.rustBaseline.' + uri.query; }
    private async baseline(uri: vscode.Uri, hash: Baseline) {
        try { await this.state.update(this.key(uri), hash); } catch (e) { this.output.appendLine('Could not persist conflict guard: ' + String(e)); }
    }
    private get(uri: vscode.Uri): Promise<Entry> {
        trusted();
        if (!isVirtual(uri) || !/^[0-9a-f-]{36}$/i.test(uri.query)) throw vscode.FileSystemError.FileNotFound(uri);
        const id = uri.toString();
        let entry = this.entries.get(id);
        if (!entry) {
            entry = DocumentSession.open(origin(uri).fsPath, this.engine).then(async session => {
                const stored = this.state.get<Baseline>(this.key(uri));
                const expected = stored && typeof stored.hash === 'string' && typeof stored.target === 'string' ? stored : session.baseline;
                if (!this.state.get(this.key(uri))) await this.baseline(uri, expected);
                if (session.warnings.trim()) this.output.appendLine('DTC emitted warnings while opening ' + origin(uri).fsPath);
                return {session, expected};
            }).catch(e => { this.entries.delete(id); throw e; });
            this.entries.set(id,entry);
        }
        return entry;
    }
    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
        if (!isVirtual(uri)) return {type:vscode.FileType.Directory, ctime:0,mtime:0,size:0};
        const {session} = await this.get(uri);
        return {type:vscode.FileType.File,ctime:session.mtime,mtime:session.mtime,size:session.bytes.length};
    }
    async readFile(uri: vscode.Uri): Promise<Uint8Array> { return (await this.get(uri)).session.bytes; }
    async writeFile(uri: vscode.Uri, content: Uint8Array, _options: {create:boolean;overwrite:boolean}): Promise<void> {
        const id=uri.toString();
        if (this.reloading.has(id)) throw vscode.FileSystemError.Unavailable('Reload in progress; retry Save when complete.');
        this.saving.set(id,(this.saving.get(id) ?? 0)+1);
        try {
            const entry = await this.get(uri);
            this.diagnostics.delete(uri);
            const result = await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:'DTB Workbench: recompiling DTS'}, async () =>
                entry.session.save(content,config().get('createBackup',true),() => entry.expected, async () => {
                    if (config().get<string>('saveMode','automatic') !== 'confirm') return true;
                    const answer = await vscode.window.showWarningMessage(
                        'Compile and replace ' + path.basename(entry.session.source) + '?',
                        {modal:true,detail:'The original file is replaced only after successful compilation.'}, 'Compile and Save');
                    return answer === 'Compile and Save';
                },baseline => { entry.expected = baseline; })
            );
            if (result.changed) {
                await this.baseline(uri, entry.expected);
                this.output.appendLine('Saved: ' + entry.session.source);
                this.publishDiagnostics(uri,result.warnings);
                vscode.window.setStatusBarMessage('DTB Workbench: compiled and saved ' + path.basename(entry.session.source),5000);
                if (result.warnings.trim()) void vscode.window.showWarningMessage('DTB saved with compiler warnings. See DTB Workbench output.','Show Output').then(a => {if (a) this.output.show(true);});
            }
        } catch (e) {
            if (e instanceof EngineFailure) this.publishDiagnostics(uri,e.diagnostics);
            const detail = message(e);
            this.output.appendLine('Save failed: ' + detail);
            void vscode.window.showErrorMessage(detail,'Show Output').then(a => {if(a) this.output.show(true);});
            // Throw so VS Code keeps the text document dirty.
            throw vscode.FileSystemError.Unavailable(detail);
        } finally {
            const count=(this.saving.get(id) ?? 1)-1;
            if(count>0)this.saving.set(id,count);else this.saving.delete(id);
        }
    }
    private publishDiagnostics(uri: vscode.Uri, log: string) {
        const diagnostics: vscode.Diagnostic[] = [];
        const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
        for (const line of log.split(/\r?\n/)) {
            const m = /^(Error|Warning):\s+[^:]*:(\d+)\.(\d+)(?:-[\d.]+)?\s*:?\s*(.*)/i.exec(line);
            if (!m) continue;
            const row = Math.max(0,Number(m[2])-1);
            const col = Math.max(0,Number(m[3])-1);
            if (doc && row >= doc.lineCount) continue;
            const end = doc ? Math.min(col+1,doc.lineAt(row).text.length) : col+1;
            const range = new vscode.Range(row,Math.min(col,end),row,end);
            const d = new vscode.Diagnostic(range,m[4] || line,m[1].toLowerCase() === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
            d.source = 'dtc';
            diagnostics.push(d);
        }
        this.diagnostics.set(uri,diagnostics);
    }
    async reload(editor: vscode.TextEditor) {
        const doc=editor.document;
        const uri=doc.uri;
        const id=uri.toString();
        if(this.saving.has(id)||this.reloading.has(id))throw new Error('Wait for the active save or reload to complete.');
        this.reloading.add(id);
        try {
            const version=doc.version;
            const session=await DocumentSession.open(origin(uri).fsPath,this.engine);
            if(doc.isClosed||doc.version!==version||vscode.window.activeTextEditor?.document.uri.toString()!==id)
                throw new Error('Document changed or focus moved during reload; retry without editing.');
            const replacement=new TextDecoder('utf-8',{fatal:true}).decode(session.bytes);
            const applied=await editor.edit(builder=>builder.replace(new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),replacement));
            if(!applied)throw new Error('VS Code could not replace the document. Original DTB remains unchanged.');
            // Only advance the baseline after the new text was applied successfully.
            const entry={session,expected:session.baseline};
            this.entries.set(id,Promise.resolve(entry));
            await this.baseline(uri,entry.expected);
            this.diagnostics.delete(uri);
        } finally { this.reloading.delete(id); }
        // Mark the reloaded text clean (the session cache matches it, so this is a no-op).
        if(doc.isDirty)await doc.save();
    }
    markEdited(uri: vscode.Uri) {
        const entry=this.entries.get(uri.toString());
        if(entry)void entry.then(e=>e.session.markEdited(),()=>undefined);
    }
    close(uri: vscode.Uri, dirty: boolean) {
        const id=uri.toString();
        const pending=this.entries.get(id);
        this.entries.delete(id);
        this.diagnostics.delete(uri);
        // Retain the conflict guard for hot-exit, but finalize only an owned backup
        // after a successful, clean editing session. Never unlink a guessed filename.
        if(pending)void pending.then(async entry=>{
            const removed=await entry.session.close(!dirty);
            if(removed)this.output.appendLine('Removed session backup after close: '+entry.session.source);
        }).catch(e=>this.output.appendLine('Session backup retained: '+message(e)));
    }
    watch(): vscode.Disposable { return new vscode.Disposable(() => {}); }
    readDirectory(): [string,vscode.FileType][] { return []; }
    createDirectory(): void { throw vscode.FileSystemError.NoPermissions('Virtual DTS documents cannot create directories.'); }
    delete(): void { throw vscode.FileSystemError.NoPermissions('Delete the original DTB explicitly in Explorer.'); }
    rename(): void { throw vscode.FileSystemError.NoPermissions('Rename the original DTB explicitly in Explorer.'); }
    dispose() { this.events.dispose(); this.entries.clear(); }
}

export function activate(context: vscode.ExtensionContext): void {
    const output = vscode.window.createOutputChannel('DTB Workbench');
    const diagnostics = vscode.languages.createDiagnosticCollection('dtc');
    const engine = new Engine(context.extensionPath, () => {
        const backend=config().get<CompilerBackend>('compilerBackend','bundled');
        const executable=backend==='bundled'?bundledDtc(context.extensionPath):
            backend==='system'?(config().get<string>('dtcPath','').trim()||'dtc'):
                config().get('dockerExecutable','docker');
        return {backend,executable,dockerDir:context.asAbsolutePath('docker'),
            timeoutSeconds:Math.round(Math.max(5,Math.min(300,config().get('conversionTimeoutSeconds',60))))};
    }, m => output.appendLine(m));
    const provider = new DtsProvider(engine,context.workspaceState,output,diagnostics);
    context.subscriptions.push(output,diagnostics,provider,vscode.workspace.registerFileSystemProvider(SCHEME,provider,{isCaseSensitive:process.platform !== 'win32',isReadonly:false}));
    async function openNative(source: vscode.Uri,column?: vscode.ViewColumn) {
        trusted();
        if (!isDtb(source)) throw new Error('DTB Workbench supports local .dtb files. In remote sessions the native compiler must run on the extension host.');
        const existing = vscode.workspace.textDocuments.find(d => isVirtual(d.uri) && origin(d.uri).toString() === source.toString());
        let doc = existing ?? await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:'DTB Workbench: decompiling DTB'},() => vscode.workspace.openTextDocument(mapped(source)));
        if (doc.languageId !== LANGUAGE) doc = await vscode.languages.setTextDocumentLanguage(doc,LANGUAGE);
        return vscode.window.showTextDocument(doc,{viewColumn:column,preview:false,preserveFocus:false});
    }
    function showError(e: unknown) {
        output.appendLine(message(e));
        void vscode.window.showErrorMessage(message(e),'Show Output').then(a => {if (a) output.show(true);});
    }
    const nativeProvider: vscode.CustomReadonlyEditorProvider = {
        openCustomDocument(uri) { return {uri,dispose() {}}; },
        async resolveCustomEditor(document, panel) {
            panel.webview.html = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body><p>Opening editable device tree source…</p></body></html>';
            const column = panel.viewColumn;
            try {
                await openNative(document.uri,column);
                // Close only this launcher tab; never close unrelated or dirty text editors.
                const group = vscode.window.tabGroups.all.find(g => g.viewColumn === column);
                const tab = group?.tabs.find(t => t.input instanceof vscode.TabInputCustom && t.input.viewType === VIEW && t.input.uri.toString() === document.uri.toString());
                if (tab) await vscode.window.tabGroups.close(tab,true);
            } catch(e) {
                panel.webview.html = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body><h2>Could not open the DTB</h2><p>Check the configured compiler backend and the DTB Workbench output channel. Close this tab and try again, or use DTB Workbench: Open DTB as Editable DTS.</p></body></html>';
                showError(e);
            }
        }
    };
    context.subscriptions.push(vscode.window.registerCustomEditorProvider(VIEW,nativeProvider));
    context.subscriptions.push(vscode.commands.registerCommand('dtbWorkbench.openDtb',async (source?: vscode.Uri) => {
        try {
            if (!source) source = (await vscode.window.showOpenDialog({canSelectMany:false,filters:{'Device tree blob':['dtb','DTB']}}))?.[0];
            if (source) await openNative(source);
        } catch(e) { showError(e); }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('dtbWorkbench.exportDts',async () => {
        try {
            const doc = vscode.window.activeTextEditor?.document;
            if (!doc || !isVirtual(doc.uri)) throw new Error('Open an editable DTB Workbench document first.');
            const source = origin(doc.uri);
            const destination = await vscode.window.showSaveDialog({defaultUri:source.with({path:source.path.replace(/\.dtb$/i,'.dts')}),filters:{'Device tree source':['dts']}});
            if (!destination) return;
            if (!/\.dts$/i.test(destination.path)) throw new Error('Export must use the .dts extension.');
            if (destination.scheme === 'file') {
                const stat = await fs.lstat(destination.fsPath).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return undefined; });
                if (stat?.isSymbolicLink()) throw new Error('Export destination must not be a symbolic link.');
                if (stat) {
                    const [from,to] = await Promise.all([fs.stat(source.fsPath),fs.stat(destination.fsPath)]);
                    if (from.dev === to.dev && from.ino === to.ino) throw new Error('Export destination points to the original DTB.');
                }
            }
            await vscode.workspace.fs.writeFile(destination,Buffer.from(doc.getText(),'utf8'));
            vscode.window.setStatusBarMessage('DTS exported.',3000);
        } catch(e) { showError(e); }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('dtbWorkbench.reload',async () => {
        try {
            const doc = vscode.window.activeTextEditor?.document;
            if (!doc || !isVirtual(doc.uri)) throw new Error('Open an editable DTB Workbench document first.');
            if (doc.isDirty && await vscode.window.showWarningMessage('Discard unsaved DTS edits and reload the current DTB?',{modal:true},'Discard and Reload') !== 'Discard and Reload') return;
            const editor=vscode.window.activeTextEditor;
            if(!editor||editor.document!==doc)throw new Error('Focus moved; retry reload.');
            await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:'DTB Workbench: reloading from DTB'},()=>provider.reload(editor));
        } catch(e) { showError(e); }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('dtbWorkbench.checkCompiler',async () => {
        try { trusted(); const backend=config().get<CompilerBackend>('compilerBackend','bundled'); await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:"DTB Workbench: checking compiler"},()=>engine.prepare(backend==='docker')); void vscode.window.showInformationMessage('DTB Workbench compiler ready: '+backend); } catch (e) {showError(e);}
    }));
    context.subscriptions.push(vscode.commands.registerCommand('dtbWorkbench.showOutput',() => output.show()));
    // Content changes invalidate cleanup eligibility until the next successful save.
    context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
        if (isVirtual(event.document.uri) && event.contentChanges.length) provider.markEdited(event.document.uri);
    }));
    const hasOpenTextTab=(uri:vscode.Uri)=>vscode.window.tabGroups.all.some(group=>
        group.tabs.some(tab=>tab.input instanceof vscode.TabInputText && tab.input.uri.toString()===uri.toString()));
    // Closing the last actual text tab is the normal cleanup trigger; a text
    // document can be cached after closing a tab or closed by a language change.
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(event=>{
        for(const tab of event.closed){
            if(!(tab.input instanceof vscode.TabInputText))continue;
            const uri=tab.input.uri;
            if(!isVirtual(uri)||hasOpenTextTab(uri))continue;
            const doc=vscode.workspace.textDocuments.find(d=>d.uri.toString()===uri.toString());
            provider.close(uri,tab.isDirty||Boolean(doc?.isDirty));
        }
    }));
    context.subscriptions.push(vscode.workspace.onDidCloseTextDocument(doc => {
        if (isVirtual(doc.uri) && !hasOpenTextTab(doc.uri)) provider.close(doc.uri,doc.isDirty);
    }));
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,100);
    status.text = '$(file-code) DTB → DTS'; status.tooltip = 'Edits compile back into the original DTB on Save. Click for compiler output.'; status.command = 'dtbWorkbench.showOutput';
    const refreshStatus = () => {const doc = vscode.window.activeTextEditor?.document; if (doc && isVirtual(doc.uri)) status.show(); else status.hide();};
    context.subscriptions.push(status,vscode.window.onDidChangeActiveTextEditor(refreshStatus));
    refreshStatus();
}

export function deactivate(): void {}
