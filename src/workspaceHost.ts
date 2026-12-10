/**
 * Bridges the pure core to VS Code: file reading (preferring unsaved editor
 * buffers), file-existence checks, and workspace file discovery.
 */
import { readFileSync, statSync } from 'node:fs';
import * as vscode from 'vscode';
import { normalizePath } from './core/paths';
import type { ProjectHost } from './core/project';
import { loadPathConfig, type PathConfig } from './core/resolve';

export class WorkspaceHost implements ProjectHost {
  /** Contents of open, unsaved documents, keyed by normalised path. */
  private readonly overrides = new Map<string, string>();
  private existsCache = new Map<string, boolean>();
  maxFileSizeBytes = 512 * 1024;

  /** Uses the editor's current (possibly unsaved) text for a file. */
  setOverride(file: string, text: string) {
    this.overrides.set(file, text);
  }

  hasOverride(file: string): boolean {
    return this.overrides.has(file);
  }

  clearOverride(file: string) {
    this.overrides.delete(file);
  }

  /** Clears cached existence checks. Call at the start of each search. */
  resetExistsCache() {
    this.existsCache = new Map();
  }

  readFile(file: string): string | undefined {
    const override = this.overrides.get(file);
    if (override !== undefined) return override;
    try {
      if (statSync(file).size > this.maxFileSizeBytes) return undefined;
      return readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
  }

  fileExists = (file: string): boolean => {
    let exists = this.existsCache.get(file);
    if (exists === undefined) {
      try {
        exists = this.overrides.has(file) || statSync(file).isFile();
      } catch {
        exists = false;
      }
      this.existsCache.set(file, exists);
    }
    return exists;
  };
}

/** Lists workspace source files matching the configured include/exclude globs. */
export async function findSourceFiles(token?: vscode.CancellationToken): Promise<string[]> {
  const config = vscode.workspace.getConfiguration('propFinder');
  const include = config.get<string>('include') || '**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}';
  const exclude = config.get<string>('exclude') || '**/node_modules/**';
  const uris = await vscode.workspace.findFiles(include, exclude, undefined, token);
  return uris
    .filter((u) => u.scheme === 'file')
    .map((u) => normalizePath(u.fsPath))
    .filter((f) => !f.endsWith('.d.ts') && !/\.min\.(c|m)?js$/.test(f));
}

/** Loads path mappings from every tsconfig.json / jsconfig.json in the workspace. */
export async function loadPathConfigs(host: WorkspaceHost): Promise<PathConfig[]> {
  const uris = await vscode.workspace.findFiles('**/{tsconfig,jsconfig}*.json', '**/node_modules/**');
  // Prefer the canonical tsconfig.json/jsconfig.json when a folder also has variants like tsconfig.app.json.
  const configs: PathConfig[] = [];
  const dirsWithConfig = new Set<string>();
  const sorted = uris
    .map((u) => normalizePath(u.fsPath))
    .sort((a, b) => Number(!/\/(ts|js)config\.json$/.test(a)) - Number(!/\/(ts|js)config\.json$/.test(b)));
  for (const file of sorted) {
    const config = loadPathConfig(file, (p) => host.readFile(p));
    if (config && !dirsWithConfig.has(config.dir)) {
      dirsWithConfig.add(config.dir);
      configs.push(config);
    }
  }
  return configs;
}
