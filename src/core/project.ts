/**
 * Cross-file component identity.
 *
 * Every JSX usage is mapped to a *canonical key* that identifies the component
 * it refers to, regardless of how it was imported:
 *
 *   file:/app/src/Button.tsx#Button        a component declared in a workspace file
 *   module:@mui/material#Button            an export of an external package
 *   file:/app/src/App.tsx#inner:Row@1234   a component declared in a nested scope
 *   global:Foo                             no binding (undeclared)
 *
 * `import { Button } from './ui'`, `import Btn from './Button'` (default export),
 * `import * as UI from '@/ui'` + `<UI.Button>` all produce the same key as long
 * as they ultimately point at the same declaration, because imports are
 * followed through re-exports and barrel files (`export * from`, `export { X } from`).
 * Two unrelated components that happen to share a name get different keys.
 */
import { analyzeFile, type BindingRef, type FileAnalysis, type JsxUsage } from './analyze';
import { dirname, join } from './paths';
import type { ModuleResolver } from './resolve';

/**
 * Identity of a module that couldn't be resolved to a workspace source file.
 * Bare specifiers (`react`, `@mui/material`) are identified by name; relative or
 * absolute ones (`./icon.svg`, `/src/X`) by their absolute path, so two files
 * importing the same asset match and two different `./icon.svg` files don't.
 */
function externalModuleId(fromFile: string, source: string): string {
  if (source.startsWith('.') || source.startsWith('/')) return `path:${join(dirname(fromFile), source)}`;
  return source;
}

/** Result of resolving a name: either a concrete binding or a module namespace object. */
type Resolved =
  | { kind: 'binding'; key: string }
  | { kind: 'namespace'; file?: string; module?: string };

export interface ProjectHost {
  /** Returns file contents, or undefined if the file doesn't exist / can't be read. */
  readFile(path: string): string | undefined;
}

export class ProjectIndex {
  private readonly analyses = new Map<string, FileAnalysis>();
  private exportCache = new Map<string, Resolved | undefined>();
  /** Incremented whenever a re-export cycle is hit; results affected by one aren't cached. */
  private cycleHits = 0;

  constructor(
    private readonly host: ProjectHost,
    public resolver: ModuleResolver,
  ) {}

  /** Parsed analysis of a file (cached until `invalidate`). */
  analyze(file: string): FileAnalysis | undefined {
    let analysis = this.analyses.get(file);
    if (!analysis) {
      const code = this.host.readFile(file);
      if (code === undefined) return undefined;
      analysis = analyzeFile(code, file);
      this.analyses.set(file, analysis);
    }
    return analysis;
  }

  /** Drops the cached analysis for a changed file. */
  invalidate(file?: string): void {
    if (file) this.analyses.delete(file);
    else this.analyses.clear();
    this.exportCache = new Map();
  }

  /** Swaps the resolver (e.g. when tsconfig files change) and clears export resolution. */
  setResolver(resolver: ModuleResolver): void {
    this.resolver = resolver;
    this.exportCache = new Map();
  }

  /** Canonical key of the component a binding (plus member path) refers to. */
  canonicalKey(file: string, ref: BindingRef, members: string[]): string {
    let resolved: Resolved;
    switch (ref.kind) {
      case 'import':
        resolved = this.resolveImport(file, ref.source, ref.imported);
        break;
      case 'local':
        resolved = { kind: 'binding', key: `file:${file}#${ref.name}` };
        break;
      case 'inner':
        resolved = { kind: 'binding', key: `file:${file}#inner:${ref.name}@${ref.start}` };
        break;
      default:
        resolved = { kind: 'binding', key: `global:${ref.name}` };
    }

    // Walk member accesses: `<UI.Button>` on a namespace resolves `Button` inside it.
    const rest = [...members];
    while (resolved.kind === 'namespace' && rest.length > 0) {
      const member = rest.shift()!;
      resolved = resolved.file
        ? this.resolveExport(resolved.file, member, new Set()) ?? { kind: 'binding', key: `file:${resolved.file}#export:${member}` }
        : { kind: 'binding', key: `module:${resolved.module}#${member}` };
    }
    const base =
      resolved.kind === 'binding'
        ? resolved.key
        : resolved.file
          ? `file:${resolved.file}#*`
          : `module:${resolved.module}#*`;
    return rest.length ? `${base}.${rest.join('.')}` : base;
  }

  /** Canonical key for a usage found in `file`. */
  usageKey(file: string, usage: JsxUsage): string {
    return this.canonicalKey(file, usage.ref, usage.members);
  }

  private resolveImport(file: string, source: string, imported: string): Resolved {
    const target = this.resolver.resolve(file, source);
    if (!target) {
      const id = externalModuleId(file, source);
      return imported === '*' ? { kind: 'namespace', module: id } : { kind: 'binding', key: `module:${id}#${imported}` };
    }
    if (imported === '*') return { kind: 'namespace', file: target };
    return this.resolveExport(target, imported, new Set()) ?? { kind: 'binding', key: `file:${target}#export:${imported}` };
  }

  /**
   * Finds what `exportName` of `file` ultimately refers to, following re-exports
   * and `export *`. Returns undefined if the file doesn't export that name.
   */
  private resolveExport(file: string, exportName: string, stack: Set<string>): Resolved | undefined {
    const cacheKey = `${file}#${exportName}`;
    if (this.exportCache.has(cacheKey)) return this.exportCache.get(cacheKey);
    if (stack.has(cacheKey)) {
      // Circular re-exports: this branch contributes nothing.
      this.cycleHits++;
      return undefined;
    }
    stack.add(cacheKey);
    const hitsBefore = this.cycleHits;
    const result = this.resolveExportUncached(file, exportName, stack);
    stack.delete(cacheKey);
    // A result computed while a cycle was cut short depends on where the walk
    // started, so only cache answers that are complete.
    if (this.cycleHits === hitsBefore) this.exportCache.set(cacheKey, result);
    return result;
  }

  private resolveExportUncached(file: string, exportName: string, seen: Set<string>): Resolved | undefined {
    const analysis = this.analyze(file);
    if (!analysis) return undefined;

    const entry = analysis.exports.get(exportName);
    if (entry?.kind === 'local') return { kind: 'binding', key: `file:${file}#${entry.name}` };
    if (entry?.kind === 'reexport') {
      const target = this.resolver.resolve(file, entry.source);
      if (!target) {
        const id = externalModuleId(file, entry.source);
        return entry.imported === '*' ? { kind: 'namespace', module: id } : { kind: 'binding', key: `module:${id}#${entry.imported}` };
      }
      if (entry.imported === '*') return { kind: 'namespace', file: target };
      return this.resolveExport(target, entry.imported, seen) ?? { kind: 'binding', key: `file:${target}#export:${entry.imported}` };
    }

    // `export *` never re-exports `default`.
    if (exportName === 'default') return undefined;
    for (const source of analysis.starExports) {
      const target = this.resolver.resolve(file, source);
      if (!target) continue; // can't see inside external packages
      const found = this.resolveExport(target, exportName, seen);
      if (found) return found;
    }
    return undefined;
  }
}
