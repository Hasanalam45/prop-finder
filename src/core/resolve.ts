/**
 * Module resolution: turns an import specifier (`./Button`, `@/components/ui`,
 * `react`) into an absolute file path in the workspace, or `undefined` for
 * external packages. Supports relative paths, directory `index` files,
 * TypeScript's ESM-style `.js` specifiers, and tsconfig/jsconfig `baseUrl` + `paths`.
 */
import { dirname, isWithin, join, normalizePath } from './paths';

/** Extensions tried, in order, when an import omits its extension (TypeScript's order). */
export const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

/** Path-mapping configuration from one tsconfig.json / jsconfig.json. */
export interface PathConfig {
  /** Directory containing the config file; the config applies to files beneath it. */
  dir: string;
  /** Absolute baseUrl, if set. */
  baseUrl?: string;
  /** `paths` patterns with targets already made absolute. */
  paths: Array<{ pattern: string; targets: string[] }>;
}

export interface ResolverOptions {
  /**
   * Maps a found path to its canonical on-disk spelling. On case-insensitive
   * file systems `./button` finds `Button.tsx`; without this the two spellings
   * would be treated as different components.
   */
  canonicalize?: (path: string) => string;
}

export class ModuleResolver {
  private readonly cache = new Map<string, string | undefined>();
  private readonly configs: PathConfig[];

  /**
   * @param fileExists checks whether a normalised absolute path is a file
   * @param configs path configs, any order; the nearest ancestor config wins
   */
  constructor(
    private readonly fileExists: (path: string) => boolean,
    configs: PathConfig[] = [],
    private readonly options: ResolverOptions = {},
  ) {
    // Deepest directories first so `find` returns the nearest config.
    this.configs = [...configs].sort((a, b) => b.dir.length - a.dir.length);
  }

  /** Resolves `source` imported from `fromFile`. `undefined` means external / unresolvable. */
  resolve(fromFile: string, source: string): string | undefined {
    const key = `${dirname(fromFile)}\0${source}`;
    if (this.cache.has(key)) return this.cache.get(key);
    let resolved = this.resolveUncached(fromFile, source);
    if (resolved && this.options.canonicalize) resolved = this.options.canonicalize(resolved);
    this.cache.set(key, resolved);
    return resolved;
  }

  private resolveUncached(fromFile: string, source: string): string | undefined {
    if (source.startsWith('./') || source.startsWith('../') || source === '.' || source === '..') {
      return this.tryPath(join(dirname(fromFile), source), isDirectorySpecifier(source));
    }
    if (source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(source)) return this.tryPath(normalizePath(source), source.endsWith('/'));

    const config = this.configs.find((c) => isWithin(c.dir, fromFile));
    if (!config) return undefined;

    // Like tsc: the pattern with the longest prefix before `*` wins; exact patterns beat wildcards.
    let best: { targets: string[]; match: string; score: number } | undefined;
    for (const { pattern, targets } of config.paths) {
      const match = matchPattern(pattern, source);
      if (match === undefined) continue;
      const score = pattern.includes('*') ? pattern.indexOf('*') : Number.MAX_SAFE_INTEGER;
      if (!best || score > best.score) best = { targets, match, score };
    }
    if (best) {
      for (const target of best.targets) {
        const hit = this.tryPath(normalizePath(target.replace('*', best.match)), isDirectorySpecifier(source));
        if (hit) return hit;
      }
    }
    if (config.baseUrl) return this.tryPath(join(config.baseUrl, source), isDirectorySpecifier(source));
    return undefined;
  }

  /**
   * Tries `base` as a file, with each extension, then as a directory with an
   * index file. `directoryOnly` is for specifiers like `.`, `..` or `./ui/`
   * that can only mean a directory.
   */
  private tryPath(rawBase: string, directoryOnly = false): string | undefined {
    const base = rawBase.length > 1 ? rawBase.replace(/\/+$/, '') : rawBase;
    if (!directoryOnly) {
      if (SOURCE_EXTENSIONS.some((ext) => base.endsWith(ext)) && this.fileExists(base)) return base;
      // TS ESM projects import './Button.js' when the file on disk is Button.tsx.
      const jsLike = base.match(/^(.*)\.(js|jsx|mjs|cjs)$/);
      if (jsLike) {
        for (const ext of ['.ts', '.tsx', '.mts', '.cts']) {
          if (this.fileExists(jsLike[1] + ext)) return jsLike[1] + ext;
        }
      }
      for (const ext of SOURCE_EXTENSIONS) if (this.fileExists(base + ext)) return base + ext;
    }
    for (const ext of SOURCE_EXTENSIONS) {
      const index = join(base, `index${ext}`);
      if (this.fileExists(index)) return index;
    }
    return undefined;
  }
}

function isDirectorySpecifier(source: string): boolean {
  return source === '.' || source === '..' || source.endsWith('/');
}

/** Matches a tsconfig `paths` pattern with at most one `*`. Returns the `*` capture, '' for exact matches. */
export function matchPattern(pattern: string, source: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === source ? '' : undefined;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (source.length >= prefix.length + suffix.length && source.startsWith(prefix) && source.endsWith(suffix)) {
    return source.slice(prefix.length, source.length - suffix.length);
  }
  return undefined;
}

/** Parses JSON with comments and trailing commas (the tsconfig dialect). */
export function parseJsonc(text: string): unknown {
  // Pass 1: strip comments, leaving string contents untouched.
  let stripped = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      stripped += ch;
      if (ch === '\\') stripped += text[++i] ?? '';
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      stripped += ch;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      stripped += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      stripped += ch;
    }
  }
  // Pass 2: drop commas that are followed only by whitespace and a closing bracket, outside strings.
  let out = '';
  inString = false;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (inString) {
      out += ch;
      if (ch === '\\') out += stripped[++i] ?? '';
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === ',') {
      let j = i + 1;
      while (j < stripped.length && /\s/.test(stripped[j])) j++;
      if (stripped[j] === '}' || stripped[j] === ']') continue;
    }
    out += ch;
  }
  return JSON.parse(out);
}

interface RawCompilerOptions {
  baseUrl?: string;
  paths?: Record<string, string[]>;
}

/** Path settings accumulated along an `extends` chain. */
interface ResolvedOptions {
  baseUrl?: string;
  paths?: Record<string, string[]>;
  /** Directory of the config that declared `paths` (targets are relative to it when there's no baseUrl). */
  pathsBase?: string;
}

/**
 * Loads one config and everything it extends. Later `extends` entries override
 * earlier ones, and the config's own options override everything it extends,
 * as tsc does. `baseUrl` is resolved relative to the config that declares it.
 */
function loadOptions(file: string, readFile: (p: string) => string | undefined, seen: Set<string>): ResolvedOptions {
  if (seen.has(file)) return {};
  seen.add(file);
  const text = readFile(file);
  if (text === undefined) return {};
  let json: { extends?: string | string[]; compilerOptions?: RawCompilerOptions };
  try {
    json = parseJsonc(text) as typeof json;
  } catch {
    return {};
  }
  const dir = dirname(file);
  const result: ResolvedOptions = {};
  const bases = json.extends === undefined ? [] : Array.isArray(json.extends) ? json.extends : [json.extends];
  for (const ext of bases) {
    // Package-based extends (e.g. "@tsconfig/node18") rarely define paths; skip them.
    if (typeof ext !== 'string' || !ext.startsWith('.')) continue;
    const parent = loadOptions(join(dir, ext.endsWith('.json') ? ext : `${ext}.json`), readFile, seen);
    if (parent.baseUrl !== undefined) result.baseUrl = parent.baseUrl;
    if (parent.paths !== undefined) {
      result.paths = parent.paths;
      result.pathsBase = parent.pathsBase;
    }
  }
  const opts = json.compilerOptions ?? {};
  if (opts.baseUrl !== undefined) result.baseUrl = join(dir, opts.baseUrl);
  if (opts.paths) {
    result.paths = opts.paths;
    result.pathsBase = dir;
  }
  return result;
}

/** Loads the path mapping of a tsconfig/jsconfig, following relative `extends` chains. */
export function loadPathConfig(configPath: string, readFile: (p: string) => string | undefined): PathConfig | undefined {
  const file = normalizePath(configPath);
  const { baseUrl, paths, pathsBase } = loadOptions(file, readFile, new Set());
  if (baseUrl === undefined && paths === undefined) return undefined;
  // `paths` targets are relative to baseUrl when set, else to the config declaring `paths`.
  const targetBase = baseUrl ?? pathsBase ?? dirname(file);
  return {
    dir: dirname(file),
    baseUrl,
    paths: Object.entries(paths ?? {}).map(([pattern, targets]) => ({
      pattern,
      targets: (Array.isArray(targets) ? targets : []).map((t) => join(targetBase, t)),
    })),
  };
}
