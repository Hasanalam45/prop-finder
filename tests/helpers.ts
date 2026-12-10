import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { join, normalizePath } from '../src/core/paths';
import { ProjectIndex } from '../src/core/project';
import { loadPathConfig, ModuleResolver } from '../src/core/resolve';

export const SAMPLE_APP = normalizePath(path.join(__dirname, 'fixtures', 'sample-app'));

export const sample = (rel: string) => join(SAMPLE_APP, rel);

const readDisk = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
};

/** All source files under a directory, as normalised paths. */
export function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(tsx?|jsx?|mjs|cjs)$/.test(entry)) out.push(full);
  }
  return out.sort();
}

/** A ProjectIndex over the on-disk sample app, with its tsconfig path aliases. */
export function sampleProject(): ProjectIndex {
  const exists = (p: string) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const config = loadPathConfig(sample('tsconfig.json'), readDisk);
  return new ProjectIndex({ readFile: readDisk }, new ModuleResolver(exists, config ? [config] : []));
}

/** A ProjectIndex over an in-memory set of files. */
export function memoryProject(files: Record<string, string>): ProjectIndex {
  const map = new Map(Object.entries(files));
  return new ProjectIndex({ readFile: (p) => map.get(p) }, new ModuleResolver((p) => map.has(p)));
}
