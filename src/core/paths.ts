/**
 * Path helpers. The core works exclusively with normalised POSIX-style absolute
 * paths (`c:/work/app/src/Button.tsx` on Windows, `/work/app/...` elsewhere) so
 * that cache keys and comparisons are stable across platforms.
 */
import path from 'node:path';

const posix = path.posix;

/** Converts any absolute path to the normalised form used by the core. */
export function normalizePath(p: string): string {
  let s = p.replace(/\\/g, '/');
  // Lower-case Windows drive letters: VS Code and Node disagree on casing.
  if (/^[A-Za-z]:\//.test(s)) s = s[0].toLowerCase() + s.slice(1);
  return posix.normalize(s);
}

export function dirname(p: string): string {
  return posix.dirname(p);
}

/** Joins and normalises. Unlike posix.resolve, safe for `c:/...` style paths. */
export function join(...parts: string[]): string {
  return posix.normalize(posix.join(...parts));
}

export function extname(p: string): string {
  return posix.extname(p);
}

/** True if `child` is `parent` or inside it. */
export function isWithin(parent: string, child: string): boolean {
  const base = parent.endsWith('/') ? parent : `${parent}/`;
  return child === parent || child.startsWith(base);
}
