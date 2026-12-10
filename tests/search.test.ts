import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyFileLimit,
  FREE_TIER_FILE_LIMIT,
  findUsagesInFile,
  NOT_SET,
  resolveTarget,
  type SearchTarget,
  summarizeProps,
  type UsageResult,
} from '../src/core/search';
import { listSourceFiles, memoryProject, SAMPLE_APP, sample, sampleProject } from './helpers';

/** Places the "cursor" at `needle` (offset of its first char + `delta`) in a sample file. */
function targetAt(rel: string, needle: string, word?: string, delta = 1) {
  const project = sampleProject();
  const file = sample(rel);
  const code = readFileSync(file, 'utf8');
  const index = code.indexOf(needle);
  expect(index, `"${needle}" not found in ${rel}`).toBeGreaterThanOrEqual(0);
  const target = resolveTarget(project, file, index + delta, word);
  return { project, target };
}

function searchAll(project: ReturnType<typeof sampleProject>, target: SearchTarget | undefined): UsageResult[] {
  expect(target).toBeDefined();
  return listSourceFiles(SAMPLE_APP).flatMap((f) => findUsagesInFile(project, f, target!));
}

const where = (results: UsageResult[]) => results.map((r) => `${r.file.slice(SAMPLE_APP.length + 1)}:${r.line}`).sort();

describe('finding usages across the sample app', () => {
  it('finds <Button> through barrels, aliases, renames, namespaces and .js specifiers', () => {
    const { project, target } = targetAt('src/App.tsx', '<Button variant="primary"');
    expect(target?.displayName).toBe('Button');
    const results = searchAll(project, target);
    expect(where(results)).toEqual([
      'src/App.tsx:10',
      'src/App.tsx:7',
      'src/components/Button.tsx:17', // usage inside the defining file
      'src/pages/Esm.tsx:5', // import '../components/Button.js'
      'src/pages/Namespace.tsx:3', // <UI.Button> via `import * as UI`
      'src/pages/Settings.tsx:8', // import { Button as Btn } from '@/components/Button'
    ]);
  });

  it('reports props for each usage', () => {
    const { project, target } = targetAt('src/App.tsx', '<Button variant="primary"');
    const byLine = new Map(searchAll(project, target).map((r) => [`${r.file.split('/').pop()}:${r.line}`, r.propsText]));
    expect(byLine.get('App.tsx:7')).toBe('variant="primary" size="lg"');
    expect(byLine.get('App.tsx:10')).toBe('variant="ghost" disabled onClick={() => go()}');
    expect(byLine.get('Settings.tsx:8')).toBe('variant="primary" {...rest}');
    expect(byLine.get('Namespace.tsx:3')).toBe('variant="primary" size="sm"');
    expect(byLine.get('Esm.tsx:5')).toBe("variant=\"ghost\" size={count > 3 ? 'lg' : 'sm'}");
  });

  it('does not match an unrelated Button, an external @mui Button, or a shadowed local', () => {
    const { project, target } = targetAt('src/App.tsx', '<Button variant="primary"');
    const files = where(searchAll(project, target)).join(' ');
    expect(files).not.toContain('Other.tsx');
    expect(files).not.toContain('mui.tsx');
    expect(files).not.toContain('Settings.tsx:9');
  });

  it('finds the unrelated Button only where it is imported', () => {
    const { project, target } = targetAt('src/pages/Other.tsx', '<Button variant="danger"');
    expect(where(searchAll(project, target))).toEqual(['src/pages/Other.tsx:3']);
  });

  it('keeps external components separate', () => {
    const { project, target } = targetAt('src/lib/mui.tsx', '<Button variant="contained"');
    expect(target?.key).toBe('module:@mui/material#Button');
    expect(where(searchAll(project, target))).toEqual(['src/lib/mui.tsx:4']);
  });

  it('matches the same result from the declaration, an import alias, a closing tag or a selection', () => {
    const fromDeclaration = targetAt('src/components/Button.tsx', 'function Button(', 'Button', 10).target;
    const fromAlias = targetAt('src/pages/Settings.tsx', 'Button as Btn', 'Btn', 10).target;
    const fromClosingTag = targetAt('src/pages/Esm.tsx', '</Button>', undefined, 3).target;
    const fromSelection = targetAt('src/pages/Namespace.tsx', 'import', 'UI.Button').target;
    const reference = targetAt('src/App.tsx', '<Button variant="primary"').target;
    for (const t of [fromDeclaration, fromAlias, fromClosingTag, fromSelection]) expect(t?.key).toBe(reference?.key);
  });

  it('follows default exports re-exported under a new name', () => {
    const { project, target } = targetAt('src/legacy.jsx', '<Card');
    expect(where(searchAll(project, target))).toEqual(['src/App.tsx:6', 'src/legacy.jsx:4']);
  });

  it('treats a shadowed local component as its own target', () => {
    const { project, target } = targetAt('src/pages/Settings.tsx', '<Button />');
    expect(where(searchAll(project, target))).toEqual(['src/pages/Settings.tsx:9']);
  });

  it('returns no target for non-components', () => {
    expect(targetAt('src/App.tsx', '<main>').target).toBeUndefined();
    expect(targetAt('src/App.tsx', 'return', 'return').target).toBeUndefined();
  });

  it('survives unparseable files', () => {
    const project = sampleProject();
    expect(() => project.analyze(sample('src/pages/Broken.tsx'))).not.toThrow();
  });
});

describe('in-memory edge cases', () => {
  it('handles circular re-exports without hanging', () => {
    const project = memoryProject({
      '/a/index.ts': `export * from './b';`,
      '/a/b.ts': `export * from './index';`,
      '/a/App.tsx': `import { Ghost } from './index';\nexport const A = () => <Ghost />;`,
    });
    const target = resolveTarget(project, '/a/App.tsx', 0, 'Ghost');
    expect(target).toBeDefined();
    expect(findUsagesInFile(project, '/a/App.tsx', target!)).toHaveLength(1);
  });

  it('matches `export default Button` imported as a default with a different name', () => {
    const project = memoryProject({
      '/p/Button.tsx': `function Button() { return null }\nexport default Button;`,
      '/p/A.tsx': `import Fancy from './Button';\nexport const A = () => <Fancy big />;`,
      '/p/B.tsx': `import { default as Plain } from './Button';\nexport const B = () => <Plain />;`,
    });
    const target = resolveTarget(project, '/p/Button.tsx', 0, 'Button')!;
    expect(findUsagesInFile(project, '/p/A.tsx', target)).toHaveLength(1);
    expect(findUsagesInFile(project, '/p/B.tsx', target)).toHaveLength(1);
  });

  it('supports compound components like <Menu.Item>', () => {
    const project = memoryProject({
      '/c/Menu.tsx': `export const Menu = Object.assign(() => null, { Item: () => null });`,
      '/c/A.tsx': `import { Menu } from './Menu';\nexport const A = () => <Menu><Menu.Item id="1" /></Menu>;`,
    });
    const target = resolveTarget(project, '/c/A.tsx', 0, 'Menu.Item')!;
    const results = findUsagesInFile(project, '/c/A.tsx', target);
    expect(results.map((r) => r.elementName)).toEqual(['Menu.Item']);
  });
});

describe('summarizeProps (Pro)', () => {
  it('counts distinct values per prop, including usages that omit it', () => {
    const { project, target } = targetAt('src/App.tsx', '<Button variant="primary"');
    const summary = summarizeProps(searchAll(project, target));
    const variant = summary.find((s) => s.prop === 'variant')!;
    expect(variant.values.map((v) => [v.value, v.count])).toEqual([
      ['"primary"', 3],
      ['"ghost"', 2],
      [NOT_SET, 1],
    ]);
    expect(variant.usedIn).toBe(5);
    // Most widely used prop first; spreads are excluded.
    expect(summary[0].prop).toBe('variant');
    expect(summary.map((s) => s.prop)).not.toContain('...');
  });
});

describe('applyFileLimit', () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => `/w/f${String(i).padStart(3, '0')}.tsx`);

  it('scans everything for small workspaces', () => {
    expect(applyFileLimit(files(FREE_TIER_FILE_LIMIT - 1), undefined, false)).toMatchObject({ truncated: false, total: 49 });
  });

  it('caps free workspaces below the limit and always includes the active file', () => {
    const all = files(300);
    const result = applyFileLimit(all, '/w/f299.tsx', false);
    expect(result).toMatchObject({ truncated: true, total: 300 });
    expect(result.files).toHaveLength(FREE_TIER_FILE_LIMIT - 1);
    expect(result.files[0]).toBe('/w/f299.tsx');
  });

  it('removes the limit for Pro', () => {
    expect(applyFileLimit(files(300), undefined, true)).toMatchObject({ truncated: false, total: 300 });
    expect(applyFileLimit(files(300), undefined, true).files).toHaveLength(300);
  });
});
