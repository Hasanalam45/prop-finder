/**
 * Single-file analysis: parses one JS/TS file with Babel and extracts
 *   - every JSX element whose name refers to a (potential) component, with the
 *     binding that name resolves to and the props passed,
 *   - the file's exports (so other files' imports can be traced back here),
 *   - its top-level bindings (imports and local declarations),
 *   - nested-scope declarations (so a cursor on a shadowing declaration targets it).
 *
 * This module is pure (no VS Code, no file system) so it can be unit tested.
 */
import { parse, type ParserPlugin } from '@babel/parser';
import _traverse, { type NodePath } from '@babel/traverse';
import { getBindingIdentifiers } from '@babel/types';
import type * as t from '@babel/types';
import { extname } from './paths';

// @babel/traverse is published as CJS with a `default` export; bundlers and
// Node disagree on interop, so accept either shape.
const traverse: typeof _traverse = ((_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse);

/** What an identifier in a file refers to. */
export type BindingRef =
  /** `import X from 'src'` (imported: "default"), `import { X }` (imported: "X"), `import * as X` (imported: "*"). */
  | { kind: 'import'; source: string; imported: string }
  /** A declaration at the top level of the file (function, class, const, ...). */
  | { kind: 'local'; name: string }
  /** A declaration inside a nested scope (e.g. a component defined inside another). */
  | { kind: 'inner'; name: string; start: number }
  /** No binding at all (a global, or undeclared). */
  | { kind: 'global'; name: string };

export type PropKind = 'string' | 'literal' | 'expression' | 'boolean' | 'element' | 'spread';

export interface PropInfo {
  /** Prop name, or `...` for spreads. */
  name: string;
  /** Normalised value used for grouping in the summary: `"primary"`, `true`, `3`, `{isOpen && x}`. */
  value: string;
  /** How the prop appears in the readable props string (long values shortened). */
  display: string;
  kind: PropKind;
}

export interface JsxUsage {
  /** Element name as written, e.g. `Button` or `UI.Button`. */
  elementName: string;
  /** Binding of the first segment of the name. */
  ref: BindingRef;
  /** Remaining member segments: `['Button']` for `<UI.Button>`. */
  members: string[];
  /** 1-based line and 0-based column (UTF-16 units) of the element's `<`, as VS Code counts lines. */
  line: number;
  column: number;
  /** Offsets of the name in the opening (and closing, if any) tag, for cursor hit-testing. */
  nameRanges: Array<[number, number]>;
  props: PropInfo[];
  /** The opening tag's source, whitespace-collapsed (for hovers). */
  source: string;
}

export type ExportEntry =
  /** Exported binding declared in this file. `name` is the *local* name. */
  | { kind: 'local'; name: string }
  /** Re-export from another module. `imported` is "default", a name, or "*" (namespace). */
  | { kind: 'reexport'; source: string; imported: string };

/** A binding declared in a nested scope, with the offsets of its declaration and references. */
export interface InnerBinding {
  ref: Extract<BindingRef, { kind: 'inner' }>;
  ranges: Array<[number, number]>;
}

export interface FileAnalysis {
  usages: JsxUsage[];
  /** export name -> what it refers to. */
  exports: Map<string, ExportEntry>;
  /** Sources of `export * from '...'`. */
  starExports: string[];
  /** Top-level binding name -> binding. */
  topLevel: Map<string, BindingRef>;
  /** Nested-scope bindings (empty in degraded mode). */
  inner: InnerBinding[];
  /** Set when the file couldn't be parsed at all. */
  parseError?: string;
  /**
   * Set when scope analysis failed (e.g. a duplicate declaration while the user is
   * mid-edit). Usages are still found, but JSX names are resolved against top-level
   * bindings only, so shadowing isn't detected in this file.
   */
  degraded?: string;
}

/** Wrappers treated as "the same component": `export default memo(forwardRef(Button))`. */
const TRANSPARENT_HOCS = new Set(['memo', 'forwardRef', 'observer', 'React.memo', 'React.forwardRef']);

const COMMON_PLUGINS: ParserPlugin[] = ['decorators-legacy', 'importAttributes', 'explicitResourceManagement'];

/** Babel parser plugins appropriate for a file extension. */
export function pluginsFor(filePath: string): ParserPlugin[] {
  const ext = extname(filePath).toLowerCase();
  // Plain .ts can't contain JSX, and enabling JSX would break `<T>value` casts.
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return ['typescript', ...COMMON_PLUGINS];
  if (ext === '.tsx') return ['typescript', 'jsx', ...COMMON_PLUGINS];
  return ['jsx', ...COMMON_PLUGINS];
}

/** Plugin sets to try in order. `.js`-like files fall back to Flow (older React Native codebases). */
function pluginAttempts(filePath: string, code: string): ParserPlugin[][] {
  const primary = pluginsFor(filePath);
  if (primary.includes('typescript')) return [primary];
  const flow: ParserPlugin[] = ['jsx', 'flow', ...COMMON_PLUGINS];
  return /@flow\b/.test(code.slice(0, 2000)) ? [flow, primary] : [primary, flow];
}

function emptyAnalysis(parseError?: string): FileAnalysis {
  return { usages: [], exports: new Map(), starExports: [], topLevel: new Map(), inner: [], parseError };
}

/** Collapses whitespace and truncates long text for display. */
function compact(source: string, max: number): string {
  const s = source.replace(/\s+/g, ' ').trim();
  return truncate(s, max);
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function nameOf(node: t.Identifier | t.StringLiteral): string {
  return node.type === 'Identifier' ? node.name : node.value;
}

/**
 * Offsets of each line start, splitting on \r\n, \r and \n only. Babel also treats
 * U+2028/U+2029 as line breaks, but VS Code doesn't, so Babel's `loc.line` can be off.
 */
function lineStarts(code: string): number[] {
  const starts = [0];
  for (let i = 0; i < code.length; i++) {
    const c = code.charCodeAt(i);
    if (c === 10) starts.push(i + 1);
    else if (c === 13) {
      if (code.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    }
  }
  return starts;
}

function positionAt(starts: number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] };
}

interface Context {
  file: FileAnalysis;
  src: (node: t.Node) => string;
  lines: number[];
}

/** Parses and analyses one file. Never throws; unparseable files yield `parseError`. */
export function analyzeFile(code: string, filePath: string): FileAnalysis {
  let lastError = 'Unknown parse error';
  for (const plugins of pluginAttempts(filePath, code)) {
    let ast: t.File;
    try {
      ast = parse(code, {
        sourceType: 'unambiguous',
        errorRecovery: true,
        allowReturnOutsideFunction: true,
        allowImportExportEverywhere: true,
        plugins,
      });
    } catch (err) {
      lastError = (err as Error).message;
      continue;
    }
    return analyzeAst(ast, code);
  }
  return emptyAnalysis(lastError);
}

function analyzeAst(ast: t.File, code: string): FileAnalysis {
  const lines = lineStarts(code);
  const src = (node: t.Node) => code.slice(node.start ?? 0, node.end ?? 0);

  const build = (): Context => {
    const file = emptyAnalysis();
    collectTopLevel(ast.program, file);
    collectExports(ast.program, file);
    return { file, src, lines };
  };

  // Scope-aware pass. Babel's scope crawler throws on things the parser recovered
  // from (e.g. `import { A } ...` twice while editing), so fall back to a pass
  // without scope tracking rather than losing the whole file.
  try {
    const ctx = build();
    const seenInner = new Set<number>();
    traverse(ast, {
      JSXOpeningElement(path) {
        const usage = readUsage(path, ctx, resolveWithScope(path, ctx.file));
        if (usage) ctx.file.usages.push(usage);
      },
      Scopable(path) {
        collectInner(path, ctx.file, seenInner);
      },
    });
    return ctx.file;
  } catch (err) {
    const ctx = build();
    ctx.file.degraded = (err as Error).message;
    try {
      traverse(ast, {
        noScope: true,
        JSXOpeningElement(path) {
          const usage = readUsage(path, ctx, (head) => ctx.file.topLevel.get(head) ?? { kind: 'global', name: head });
          if (usage) ctx.file.usages.push(usage);
        },
      });
    } catch (err2) {
      return emptyAnalysis((err2 as Error).message);
    }
    return ctx.file;
  }
}

/** Records every top-level binding: imports and local declarations. Works without scope analysis. */
function collectTopLevel(program: t.Program, out: FileAnalysis) {
  const local = (name: string) => out.topLevel.set(name, { kind: 'local', name });
  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration') {
      // Type-only imports can't be rendered as JSX.
      if (stmt.importKind === 'type' || stmt.importKind === 'typeof') continue;
      const source = stmt.source.value;
      for (const spec of stmt.specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') out.topLevel.set(spec.local.name, { kind: 'import', source, imported: 'default' });
        else if (spec.type === 'ImportNamespaceSpecifier') out.topLevel.set(spec.local.name, { kind: 'import', source, imported: '*' });
        else if (spec.importKind !== 'type' && spec.importKind !== 'typeof') {
          out.topLevel.set(spec.local.name, { kind: 'import', source, imported: nameOf(spec.imported) });
        }
      }
      continue;
    }
    const decl =
      stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration' ? stmt.declaration : stmt;
    if (!decl) continue;
    if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id) local(decl.id.name);
    else if (decl.type === 'VariableDeclaration') {
      for (const d of decl.declarations) for (const name of Object.keys(getBindingIdentifiers(d.id))) local(name);
    } else if (decl.type === 'TSEnumDeclaration' || decl.type === 'TSImportEqualsDeclaration') local(decl.id.name);
  }
}

/** Records exports. Exported imports (`import X ...; export { X }`) become re-exports. */
function collectExports(program: t.Program, out: FileAnalysis) {
  const exportLocal = (exported: string, local: string) => {
    const binding = out.topLevel.get(local);
    if (binding?.kind === 'import') {
      out.exports.set(exported, { kind: 'reexport', source: binding.source, imported: binding.imported });
    } else {
      out.exports.set(exported, { kind: 'local', name: local });
    }
  };

  for (const stmt of program.body) {
    if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.exportKind === 'type') continue;
      const decl = stmt.declaration;
      if (decl) {
        if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id) {
          out.exports.set(decl.id.name, { kind: 'local', name: decl.id.name });
        } else if (decl.type === 'VariableDeclaration') {
          // Includes destructuring: `export const { Button } = lib`.
          for (const d of decl.declarations) {
            for (const name of Object.keys(getBindingIdentifiers(d.id))) out.exports.set(name, { kind: 'local', name });
          }
        }
        continue;
      }
      for (const spec of stmt.specifiers) {
        if (spec.type === 'ExportSpecifier') {
          if (spec.exportKind === 'type') continue;
          const exported = nameOf(spec.exported);
          if (stmt.source) {
            out.exports.set(exported, { kind: 'reexport', source: stmt.source.value, imported: nameOf(spec.local) });
          } else {
            exportLocal(exported, nameOf(spec.local));
          }
        } else if (spec.type === 'ExportNamespaceSpecifier' && stmt.source) {
          out.exports.set(spec.exported.name, { kind: 'reexport', source: stmt.source.value, imported: '*' });
        } else if (spec.type === 'ExportDefaultSpecifier' && stmt.source) {
          out.exports.set(spec.exported.name, { kind: 'reexport', source: stmt.source.value, imported: 'default' });
        }
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      const decl = stmt.declaration;
      if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id) {
        out.exports.set('default', { kind: 'local', name: decl.id.name });
        continue;
      }
      // Unwrap `memo(forwardRef(Button))` down to `Button`.
      let expr: t.Node = decl;
      while (expr.type === 'CallExpression' && isTransparentHoc(expr.callee) && expr.arguments[0]) expr = expr.arguments[0];
      if (expr.type === 'Identifier') exportLocal('default', expr.name);
      // Anonymous default export: `export default () => <div/>`
      else out.exports.set('default', { kind: 'local', name: 'default' });
    } else if (stmt.type === 'ExportAllDeclaration') {
      if (stmt.exportKind !== 'type') out.starExports.push(stmt.source.value);
    }
  }
}

function isTransparentHoc(callee: t.Node): boolean {
  if (callee.type === 'Identifier') return TRANSPARENT_HOCS.has(callee.name);
  if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.property.type === 'Identifier') {
    return TRANSPARENT_HOCS.has(`${callee.object.name}.${callee.property.name}`);
  }
  return false;
}

/** Scope-accurate binding lookup for the head of a JSX name. */
function resolveWithScope(path: NodePath<t.JSXOpeningElement>, file: FileAnalysis) {
  return (head: string): BindingRef => {
    const binding = path.scope.getBinding(head);
    if (!binding) return { kind: 'global', name: head };
    if (binding.scope.path.isProgram()) return file.topLevel.get(head) ?? { kind: 'local', name: head };
    return { kind: 'inner', name: head, start: binding.identifier.start ?? 0 };
  };
}

/** Records bindings declared in nested scopes, with their declaration and reference ranges. */
function collectInner(path: NodePath, file: FileAnalysis, seen: Set<number>) {
  if (path.isProgram()) return;
  for (const [name, binding] of Object.entries(path.scope.bindings)) {
    if (binding.scope.path.isProgram()) continue;
    const start = binding.identifier.start ?? 0;
    if (seen.has(start)) continue;
    seen.add(start);
    const ranges: Array<[number, number]> = [[start, binding.identifier.end ?? start]];
    for (const ref of binding.referencePaths) ranges.push([ref.node.start ?? 0, ref.node.end ?? 0]);
    file.inner.push({ ref: { kind: 'inner', name, start }, ranges });
  }
}

/** Flattens `<A.B.C>` into ['A', 'B', 'C']. Returns undefined for `<this.X>` and namespaced names. */
function flattenName(name: t.JSXOpeningElement['name']): string[] | undefined {
  if (name.type === 'JSXIdentifier') return [name.name];
  if (name.type === 'JSXMemberExpression') {
    const object = flattenName(name.object);
    return object ? [...object, name.property.name] : undefined;
  }
  return undefined;
}

function readUsage(
  path: NodePath<t.JSXOpeningElement>,
  ctx: Context,
  resolve: (head: string) => BindingRef,
): JsxUsage | undefined {
  const node = path.node;
  const segments = flattenName(node.name);
  if (!segments) return undefined;
  const [head, ...members] = segments;
  // Same rule as React's JSX transform: a lowercase-first plain name (`<div>`,
  // `<my-element>`) is an intrinsic element; anything else (`<Über>`, `<_X>`) is a component.
  if ((members.length === 0 && /^[a-z]/.test(head)) || head === 'this') return undefined;

  const nameRanges: Array<[number, number]> = [[node.name.start ?? 0, node.name.end ?? 0]];
  const closing = (path.parent as t.JSXElement).closingElement;
  if (closing) nameRanges.push([closing.name.start ?? 0, closing.name.end ?? 0]);

  return {
    elementName: segments.join('.'),
    ref: resolve(head),
    members,
    ...positionAt(ctx.lines, node.start ?? 0),
    nameRanges,
    props: node.attributes.map((attr) => readProp(attr, ctx.src)).filter((p): p is PropInfo => !!p),
    source: compact(ctx.src(node), 2000),
  };
}

/** Longest value shown inline in the tree; hovers show the full element. */
const DISPLAY_MAX = 60;

function readProp(attr: t.JSXAttribute | t.JSXSpreadAttribute, src: (node: t.Node) => string): PropInfo | undefined {
  if (attr.type === 'JSXSpreadAttribute') {
    const expr = compact(src(attr.argument), DISPLAY_MAX);
    return { name: '...', value: `{...${expr}}`, display: `{...${expr}}`, kind: 'spread' };
  }

  const name = attr.name.type === 'JSXNamespacedName' ? `${attr.name.namespace.name}:${attr.name.name.name}` : attr.name.name;
  const value = attr.value;

  // <Button disabled />
  if (!value) return { name, value: 'true', display: name, kind: 'boolean' };

  // <Button variant="primary" />
  if (value.type === 'StringLiteral') return stringProp(name, value.value);

  if (value.type === 'JSXExpressionContainer') {
    const expr = value.expression;
    if (expr.type === 'JSXEmptyExpression') return undefined; // <X a={/* comment */} />
    // variant={"primary"} and variant={`primary`} are the same value as variant="primary".
    if (expr.type === 'StringLiteral') return stringProp(name, expr.value);
    if (expr.type === 'TemplateLiteral' && expr.expressions.length === 0) return stringProp(name, expr.quasis[0].value.cooked ?? '');
    if (expr.type === 'NumericLiteral' || expr.type === 'BooleanLiteral' || expr.type === 'NullLiteral') {
      const literal = src(expr);
      return { name, value: literal, display: `${name}={${literal}}`, kind: 'literal' };
    }
    if (expr.type === 'Identifier' && expr.name === 'undefined') {
      return { name, value: 'undefined', display: `${name}={undefined}`, kind: 'literal' };
    }
    const kind: PropKind = expr.type === 'JSXElement' || expr.type === 'JSXFragment' ? 'element' : 'expression';
    return { name, value: `{${compact(src(expr), 200)}}`, display: `${name}={${compact(src(expr), DISPLAY_MAX)}}`, kind };
  }

  // <X icon=<Icon/> /> (valid JSX, rarely used)
  return { name, value: `{${compact(src(value), 200)}}`, display: `${name}={${compact(src(value), DISPLAY_MAX)}}`, kind: 'element' };
}

function stringProp(name: string, raw: string): PropInfo {
  // Values are kept whole for grouping; long ones (SVG paths, Tailwind classes) are shortened for display.
  return { name, value: JSON.stringify(raw), display: `${name}=${JSON.stringify(truncate(raw, DISPLAY_MAX))}`, kind: 'string' };
}

/** Formats a usage's props as a readable string: `variant="primary" size="lg" disabled`. */
export function formatProps(props: PropInfo[]): string {
  return props.map((p) => p.display).join(' ');
}
