/**
 * Search operations built on the ProjectIndex: identify the component under the
 * cursor, find its usages in a file, and summarise prop values across usages.
 */
import { type BindingRef, formatProps, type JsxUsage, type PropInfo } from './analyze';
import type { ProjectIndex } from './project';

/** The component being searched for. */
export interface SearchTarget {
  /** Canonical component key (see project.ts). */
  key: string;
  /** Name as the user sees it, e.g. `Button` or `UI.Button`. */
  displayName: string;
}

/** One usage site in the workspace. */
export interface UsageResult {
  file: string;
  /** 1-based line, 0-based column. */
  line: number;
  column: number;
  elementName: string;
  props: PropInfo[];
  /** Readable props string: `variant="primary" size="lg"`. */
  propsText: string;
  /** Full opening tag source (whitespace-collapsed), for hovers. */
  source: string;
}

/**
 * Determines which component the user means.
 *
 * @param offset cursor offset in `file` (UTF-16 code units, as in VS Code)
 * @param word   the (possibly dotted) identifier under the cursor or the selected text
 *
 * Lookup order, most precise first:
 *   1. the cursor is inside a JSX tag name: that exact usage (scope-accurate);
 *   2. the cursor is on a nested-scope declaration or reference (e.g. a local
 *      `const Button` shadowing an import): that inner binding;
 *   3. `word` looked up among the file's top-level bindings, which covers the
 *      cursor on a top-level declaration (`function Button`) or an import.
 */
export function resolveTarget(project: ProjectIndex, file: string, offset: number, word?: string): SearchTarget | undefined {
  const analysis = project.analyze(file);
  if (!analysis) return undefined;

  const hit = analysis.usages.find((u) => u.nameRanges.some(([start, end]) => offset >= start && offset <= end));
  if (hit) return { key: project.usageKey(file, hit), displayName: hit.elementName };

  const inner = analysis.inner.find((b) => b.ranges.some(([start, end]) => offset >= start && offset <= end));
  if (inner) {
    const members = word?.includes('.') && word.split('.')[0] === inner.ref.name ? word.split('.').slice(1) : [];
    return { key: project.canonicalKey(file, inner.ref, members), displayName: [inner.ref.name, ...members].join('.') };
  }

  const text = word?.trim().replace(/^<\/?/, '').replace(/\/?>$/, '');
  if (!text || !/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(text)) return undefined;
  const [head, ...members] = text.split('.');
  const ref: BindingRef | undefined = analysis.topLevel.get(head);
  if (!ref) return undefined;
  return { key: project.canonicalKey(file, ref, members), displayName: text };
}

/** Finds the usages of `target` in one file. */
export function findUsagesInFile(project: ProjectIndex, file: string, target: SearchTarget): UsageResult[] {
  const analysis = project.analyze(file);
  if (!analysis) return [];
  const out: UsageResult[] = [];
  // Names alone can't be compared (`import Btn from './Button'` is still Button),
  // so every usage is resolved; module and export resolution are cached.
  for (const usage of analysis.usages) {
    if (project.usageKey(file, usage) === target.key) out.push(toResult(file, usage));
  }
  return out;
}

function toResult(file: string, usage: JsxUsage): UsageResult {
  return {
    file,
    line: usage.line,
    column: usage.column,
    elementName: usage.elementName,
    props: usage.props,
    propsText: formatProps(usage.props),
    source: usage.source,
  };
}

// ---------------------------------------------------------------------------
// Prop value summary (Pro)
// ---------------------------------------------------------------------------

/** Pseudo-value for usages where a prop wasn't passed at all. */
export const NOT_SET = '(not set)';
/** Pseudo-value for usages that don't pass the prop explicitly but spread props, so it may be set. */
export const VIA_SPREAD = '(maybe via spread)';

/** True for NOT_SET / VIA_SPREAD, which aren't real prop values. */
export function isPseudoValue(value: string): boolean {
  return value === NOT_SET || value === VIA_SPREAD;
}

export interface PropValueStat {
  value: string;
  count: number;
  usages: UsageResult[];
}

export interface PropSummary {
  prop: string;
  /** Number of usages that pass this prop. */
  usedIn: number;
  /** Distinct values, most frequent first, then NOT_SET / VIA_SPREAD for usages that omit the prop. */
  values: PropValueStat[];
}

/**
 * Groups every value passed to every prop across the given usages:
 *   variant: "primary" ×8, "ghost" ×3, "danger" ×1, (not set) ×2
 * Spread props are excluded (their contents aren't statically known).
 */
export function summarizeProps(usages: UsageResult[]): PropSummary[] {
  const byProp = new Map<string, Map<string, UsageResult[]>>();
  for (const usage of usages) {
    for (const prop of usage.props) {
      if (prop.kind === 'spread') continue;
      let values = byProp.get(prop.name);
      if (!values) byProp.set(prop.name, (values = new Map()));
      const list = values.get(prop.value) ?? [];
      // A prop repeated on one element (<X a="1" a="2">) counts once per value.
      if (!list.includes(usage)) list.push(usage);
      values.set(prop.value, list);
    }
  }

  const summaries: PropSummary[] = [];
  for (const [prop, values] of byProp) {
    const passing = new Set<UsageResult>();
    for (const list of values.values()) list.forEach((u) => passing.add(u));
    const stats: PropValueStat[] = [...values].map(([value, list]) => ({ value, count: list.length, usages: list }));
    const missing = usages.filter((u) => !passing.has(u));
    const spreading = missing.filter((u) => u.props.some((p) => p.kind === 'spread'));
    const unset = missing.filter((u) => !spreading.includes(u));
    // Real values first (most frequent first), then the pseudo-values.
    stats.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    if (unset.length) stats.push({ value: NOT_SET, count: unset.length, usages: unset });
    if (spreading.length) stats.push({ value: VIA_SPREAD, count: spreading.length, usages: spreading });
    summaries.push({ prop, usedIn: passing.size, values: stats });
  }
  // Most widely used props first.
  return summaries.sort((a, b) => b.usedIn - a.usedIn || a.prop.localeCompare(b.prop));
}

// ---------------------------------------------------------------------------
// Free-tier file limit
// ---------------------------------------------------------------------------

/** Free tier: workspaces with fewer than this many source files are fully supported. */
export const FREE_TIER_FILE_LIMIT = 50;

export interface LimitedFiles {
  files: string[];
  total: number;
  /** True when some files were skipped because of the free-tier limit. */
  truncated: boolean;
}

/**
 * Applies the free-tier limit. Pro, or workspaces under the limit, scan every
 * file. Larger free workspaces scan the active file plus the rest in path
 * order, up to FREE_TIER_FILE_LIMIT - 1 files in total (i.e. "under 50").
 */
export function applyFileLimit(files: string[], activeFile: string | undefined, isPro: boolean): LimitedFiles {
  const sorted = [...new Set(files)].sort();
  const total = sorted.length;
  if (isPro || total < FREE_TIER_FILE_LIMIT) return { files: sorted, total, truncated: false };
  const max = FREE_TIER_FILE_LIMIT - 1;
  const rest = sorted.filter((f) => f !== activeFile);
  const picked = activeFile && sorted.includes(activeFile) ? [activeFile, ...rest.slice(0, max - 1)] : rest.slice(0, max);
  return { files: picked, total, truncated: true };
}
