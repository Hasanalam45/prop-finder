/**
 * Prop Finder: VS Code entry point.
 *
 * Wires commands, views, license state and file watching to the pure core in
 * `src/core`. The flow for "Find Component Usages" is:
 *   1. figure out which component is under the cursor (resolveTarget),
 *   2. list workspace source files and apply the free-tier limit,
 *   3. analyse each file and keep the usages whose canonical key matches,
 *   4. render results in the Usages view and, for Pro, the Prop Values view.
 */
import { realpathSync } from 'node:fs';
import * as vscode from 'vscode';
import { normalizePath } from './core/paths';
import { ProjectIndex } from './core/project';
import { ModuleResolver } from './core/resolve';
import { applyFileLimit, FREE_TIER_FILE_LIMIT, findUsagesInFile, resolveTarget, type SearchTarget, type UsageResult } from './core/search';
import { PRO_LAUNCHED } from './launch';
import { type LicenseCache, type LicenseCacheEntry, type LicenseStatus, verifyLicense } from './license';
import { OPEN_LOCATION_COMMAND, PropSummaryProvider, type SearchOutcome, UsagesProvider } from './views';
import { findSourceFiles, loadPathConfigs, WorkspaceHost } from './workspaceHost';

const SUPPORTED_LANGUAGES = new Set(['javascript', 'javascriptreact', 'typescript', 'typescriptreact']);
/** A dotted identifier such as `Button`, `UI.Button` or `Über` (any Unicode letters). */
const COMPONENT_WORD = /[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*/u;
const LICENSE_STATE_KEY = 'propFinder.license';

/**
 * Canonical on-disk spelling of a path. On case-insensitive file systems an
 * editor URI or import may use different casing than the file on disk; keys
 * must agree or the same component would look like two.
 */
function canonicalPath(file: string): string {
  try {
    return normalizePath(realpathSync.native(file));
  } catch {
    return file;
  }
}

/** Canonical path of an editor document. */
function docPath(doc: vscode.TextDocument): string {
  return canonicalPath(normalizePath(doc.uri.fsPath));
}

/** Stores the last successful license check in globalState (only a hash of the key). */
class GlobalStateLicenseCache implements LicenseCache {
  constructor(private readonly state: vscode.Memento) {}
  read() {
    return this.state.get<LicenseCacheEntry>(LICENSE_STATE_KEY);
  }
  write(entry: LicenseCacheEntry) {
    return this.state.update(LICENSE_STATE_KEY, entry);
  }
  clear() {
    return this.state.update(LICENSE_STATE_KEY, undefined);
  }
}

/** Tracks whether Pro is unlocked and exposes it as the `propFinder.isPro` context key. */
class LicenseManager {
  status: LicenseStatus = { valid: false, source: 'none' };
  private readonly changed = new vscode.EventEmitter<LicenseStatus>();
  readonly onDidChange = this.changed.event;
  /** Incremented per refresh; only the newest refresh may apply its result. */
  private generation = 0;

  constructor(private readonly cache: LicenseCache) {}

  get isPro() {
    return this.status.valid;
  }

  /**
   * Re-validates the key currently in settings. If the key changes while a check
   * is in flight (e.g. the user fixes a typo), the older result is discarded and
   * `undefined` is returned for it, so a stale answer never wins.
   */
  async refresh(): Promise<LicenseStatus | undefined> {
    const generation = ++this.generation;
    const key = vscode.workspace.getConfiguration('propFinder').get<string>('licenseKey');
    const status = await verifyLicense(key, { cache: this.cache });
    if (generation !== this.generation) return undefined;
    const wasPro = this.status.valid;
    this.status = status;
    await vscode.commands.executeCommand('setContext', 'propFinder.isPro', status.valid);
    if (wasPro !== status.valid) this.changed.fire(status);
    return status;
  }
}

export function activate(context: vscode.ExtensionContext) {
  const host = new WorkspaceHost();
  const project = new ProjectIndex(host, new ModuleResolver(host.fileExists));
  const license = new LicenseManager(new GlobalStateLicenseCache(context.globalState));

  const usages = new UsagesProvider();
  const summary = new PropSummaryProvider();
  const usagesView = vscode.window.createTreeView('propFinder.usages', { treeDataProvider: usages, showCollapseAll: true });
  // The Prop Values view is only declared in package.json once Pro launches, and
  // creating a tree view VS Code doesn't know about throws during activation.
  const summaryView = PRO_LAUNCHED
    ? vscode.window.createTreeView('propFinder.propSummary', { treeDataProvider: summary, showCollapseAll: true })
    : undefined;

  /** The last search, so Refresh can repeat it and license changes can re-run it. */
  let lastSearch: { file: string; target: SearchTarget } | undefined;
  /** Incremented per search; results of a superseded search are dropped. */
  let searchGeneration = 0;

  const render = (outcome: SearchOutcome | undefined) => {
    usages.set(outcome);
    summary.set(outcome?.results, license.isPro);
    if (!outcome) {
      usagesView.description = undefined;
      if (summaryView) summaryView.description = undefined;
      usagesView.message = undefined;
      return;
    }
    const fileCount = new Set(outcome.results.map((r) => r.file)).size;
    usagesView.description = `${outcome.target.displayName} · ${outcome.results.length} in ${fileCount} file${fileCount === 1 ? '' : 's'}`;
    if (summaryView) summaryView.description = license.isPro ? outcome.target.displayName : undefined;
    const notes: string[] = [];
    if (outcome.unparseableFiles) notes.push(`${outcome.unparseableFiles} file(s) could not be parsed and were skipped.`);
    if (outcome.degradedFiles) {
      notes.push(`${outcome.degradedFiles} file(s) have duplicate declarations; shadowing isn't checked in them.`);
    }
    usagesView.message = notes.length ? notes.join(' ') : undefined;
  };

  /** Scans the workspace for usages of `target`. */
  const runSearch = async (activeFile: string, target: SearchTarget): Promise<SearchOutcome | undefined> =>
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Prop Finder: finding <${target.displayName}>`, cancellable: true },
      async (progress, token) => {
        const allFiles = (await findSourceFiles(token)).map(canonicalPath);
        if (!allFiles.includes(activeFile)) allFiles.push(activeFile);
        const { files, total, truncated } = applyFileLimit(allFiles, activeFile, license.isPro);

        const results: UsageResult[] = [];
        let unparseable = 0;
        let degraded = 0;
        const step = Math.max(1, Math.ceil(files.length / 40));
        let reported = 0;
        for (let i = 0; i < files.length; i++) {
          if (token.isCancellationRequested) return undefined;
          const analysis = project.analyze(files[i]);
          if (analysis?.parseError) unparseable++;
          else if (analysis?.degraded) degraded++;
          results.push(...findUsagesInFile(project, files[i], target));
          // Yield to the event loop regularly so the extension host stays responsive.
          if ((i + 1) % step === 0 || i === files.length - 1) {
            progress.report({ message: `${i + 1}/${files.length} files`, increment: ((i + 1 - reported) / files.length) * 100 });
            reported = i + 1;
            await new Promise((resolve) => setImmediate(resolve));
          }
        }
        results.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
        return {
          target,
          results,
          scannedFiles: files.length,
          totalFiles: total,
          truncated,
          unparseableFiles: unparseable,
          degradedFiles: degraded,
        };
      },
    );

  /** Refreshes resolver state (tsconfig paths, unsaved buffers) before a search. */
  const prepare = async () => {
    host.resetExistsCache();
    host.maxFileSizeBytes = (vscode.workspace.getConfiguration('propFinder').get<number>('maxFileSizeKB') ?? 512) * 1024;
    for (const doc of vscode.workspace.textDocuments) syncDocument(doc);
    project.setResolver(new ModuleResolver(host.fileExists, await loadPathConfigs(host), { canonicalize: canonicalPath }));
  };

  /** Searches, then renders unless a newer search started meanwhile. */
  const searchAndRender = async (file: string, target: SearchTarget) => {
    const generation = ++searchGeneration;
    const outcome = await runSearch(file, target);
    if (!outcome || generation !== searchGeneration) return undefined;
    lastSearch = { file, target };
    render(outcome);
    return outcome;
  };

  const findUsagesCommand = async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !SUPPORTED_LANGUAGES.has(editor.document.languageId) || editor.document.uri.scheme !== 'file') {
      void vscode.window.showWarningMessage('Prop Finder: open a JavaScript or TypeScript file and place the cursor on a component name.');
      return;
    }
    const doc = editor.document;
    const file = docPath(doc);
    host.setOverride(file, doc.getText());
    project.invalidate(file);
    await prepare();

    // A selection takes precedence; otherwise use the dotted identifier under the cursor.
    const selection = editor.selection;
    const position = selection.active;
    const wordRange = selection.isEmpty ? doc.getWordRangeAtPosition(position, COMPONENT_WORD) : selection;
    const word = wordRange ? doc.getText(wordRange) : undefined;
    const offset = doc.offsetAt(selection.isEmpty ? position : selection.start);

    const target = resolveTarget(project, file, offset, word);
    if (!target) {
      void vscode.window.showWarningMessage(
        word
          ? `Prop Finder: "${word}" isn't a JSX component, import or declaration in this file.`
          : 'Prop Finder: place the cursor on a component name, e.g. <Button>.',
      );
      return;
    }

    const outcome = await searchAndRender(file, target);
    if (!outcome) return;
    await vscode.commands.executeCommand('propFinder.usages.focus');
    if (outcome.truncated && PRO_LAUNCHED) {
      const choice = await vscode.window.showInformationMessage(
        `Prop Finder Free scanned ${outcome.scannedFiles} of ${outcome.totalFiles} files. Pro removes the limit.`,
        'Enter License Key',
      );
      if (choice) await vscode.commands.executeCommand('propFinder.enterLicense');
    } else if (outcome.truncated) {
      void vscode.window.showInformationMessage(
        `Prop Finder scanned ${outcome.scannedFiles} of ${outcome.totalFiles} files: it currently supports workspaces with fewer than ${FREE_TIER_FILE_LIMIT} source files.`,
      );
    }
  };

  const refreshCommand = async () => {
    if (!lastSearch) return findUsagesCommand();
    await prepare();
    await searchAndRender(lastSearch.file, lastSearch.target);
  };

  const enterLicenseCommand = async () => {
    const config = vscode.workspace.getConfiguration('propFinder');
    const key = await vscode.window.showInputBox({
      title: 'Prop Finder Pro',
      prompt: 'Paste the license key from your Gumroad receipt.',
      value: config.get<string>('licenseKey') ?? '',
      ignoreFocusOut: true,
      placeHolder: 'XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX',
    });
    if (key === undefined) return;
    await config.update('licenseKey', key.trim(), vscode.ConfigurationTarget.Global);
    const inspected = config.inspect<string>('licenseKey');
    if (inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined) {
      void vscode.window.showWarningMessage(
        'Prop Finder: this workspace sets its own propFinder.licenseKey, which overrides the key you just saved in User settings.',
      );
    }
    // The configuration listener validates the key and reports the result.
  };

  const openLocationCommand = async (file: string, line: number, column: number) => {
    const position = new vscode.Position(Math.max(0, line - 1), column);
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  };

  /**
   * Mirrors unsaved editor text into the host, but only for supported
   * languages, dirty documents and files under the size limit, so that
   * editing logs or large data files never copies their text into memory.
   */
  function syncDocument(doc: vscode.TextDocument) {
    if (doc.uri.scheme !== 'file' || !SUPPORTED_LANGUAGES.has(doc.languageId)) return;
    const file = docPath(doc);
    const text = doc.isDirty ? doc.getText() : undefined;
    if (text !== undefined && text.length <= host.maxFileSizeBytes) host.setOverride(file, text);
    else host.clearOverride(file);
  }

  // Keep the analysis cache in sync with edits and file changes.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}');
  const invalidateUri = (uri: vscode.Uri) => project.invalidate(canonicalPath(normalizePath(uri.fsPath)));
  // Creating or deleting a file can change how imports resolve anywhere.
  const invalidateAll = () => project.invalidate();

  context.subscriptions.push(
    usagesView,
    ...(summaryView ? [summaryView] : []),
    watcher,
    watcher.onDidChange(invalidateUri),
    watcher.onDidCreate(invalidateAll),
    watcher.onDidDelete(invalidateAll),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length === 0 || e.document.uri.scheme !== 'file' || !SUPPORTED_LANGUAGES.has(e.document.languageId)) {
        return;
      }
      syncDocument(e.document);
      project.invalidate(docPath(e.document));
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => host.clearOverride(docPath(doc))),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      const file = docPath(doc);
      if (!host.hasOverride(file)) return;
      host.clearOverride(file);
      project.invalidate(file);
    }),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (!PRO_LAUNCHED || !e.affectsConfiguration('propFinder.licenseKey')) return;
      const status = await license.refresh();
      if (!status) return; // superseded by a newer key change
      const key = vscode.workspace.getConfiguration('propFinder').get<string>('licenseKey');
      if (status.valid) {
        void vscode.window.showInformationMessage(`Prop Finder Pro activated${status.email ? ` for ${status.email}` : ''}. Thank you!`);
      } else if (key) {
        void vscode.window.showErrorMessage(`Prop Finder: license key not valid: ${status.reason ?? 'unknown error'}`);
      }
    }),
    license.onDidChange(() => {
      // Pro gained: re-run a search that was cut short by the free-tier limit.
      if (license.isPro && lastSearch && usages.outcome?.truncated) void refreshCommand();
      else render(usages.outcome);
    }),
    vscode.commands.registerCommand('propFinder.findUsages', findUsagesCommand),
    vscode.commands.registerCommand('propFinder.refresh', refreshCommand),
    vscode.commands.registerCommand('propFinder.clear', () => {
      searchGeneration++;
      lastSearch = undefined;
      render(undefined);
    }),
    vscode.commands.registerCommand('propFinder.enterLicense', enterLicenseCommand),
    vscode.commands.registerCommand(OPEN_LOCATION_COMMAND, openLocationCommand),
  );

  // Validate any saved key in the background; activation must not wait on the network.
  // Before the Pro launch no license check runs at all.
  if (PRO_LAUNCHED) void license.refresh();
}

export function deactivate() {
  // Nothing to clean up: all disposables are registered on the extension context.
}
