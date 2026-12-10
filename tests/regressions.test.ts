/**
 * Regression tests for defects found in the QA review (numbers refer to QA-REPORT.md).
 */
import { describe, expect, it } from 'vitest';
import { analyzeFile } from '../src/core/analyze';
import { ProjectIndex } from '../src/core/project';
import { loadPathConfig, ModuleResolver, parseJsonc } from '../src/core/resolve';
import { findUsagesInFile, NOT_SET, resolveTarget, summarizeProps, VIA_SPREAD } from '../src/core/search';
import { memoryProject } from './helpers';

/** Finds usages of the component named `word` (as seen from `from`) in each of `files`. */
function count(project: ProjectIndex, from: string, word: string, files: string[], offset = 0) {
  const target = resolveTarget(project, from, offset, word);
  expect(target, `no target for ${word}`).toBeDefined();
  return files.map((f) => findUsagesInFile(project, f, target!).length);
}

describe('PF-1 duplicate declarations no longer break analysis', () => {
  it('still finds usages in a file with a duplicate import (degraded mode)', () => {
    const result = analyzeFile(`import { Button } from './B';\nimport { Button } from './B';\nexport const A = () => <Button x="1" />;`, '/p/A.tsx');
    expect(result.parseError).toBeUndefined();
    expect(result.degraded).toMatch(/Duplicate declaration/);
    expect(result.usages).toHaveLength(1);
    expect(result.usages[0].ref).toEqual({ kind: 'import', source: './B', imported: 'Button' });
  });

  it('a broken file does not stop the rest of the search', () => {
    const project = memoryProject({
      '/p/B.tsx': `export function Button() { return null }`,
      '/p/Bad.tsx': `import { Button } from './B';\nlet x; let x;\nexport const Bad = () => <Button />;`,
      '/p/Good.tsx': `import { Button } from './B';\nexport const G = () => <Button />;`,
    });
    expect(count(project, '/p/B.tsx', 'Button', ['/p/Bad.tsx', '/p/Good.tsx'])).toEqual([1, 1]);
  });

  it('works when the active file itself has the duplicate', () => {
    const project = memoryProject({
      '/p/B.tsx': `export function Button() { return null }`,
      '/p/A.tsx': `import { Button } from './B';\nimport { Button } from './B';\nexport const A = () => <Button />;`,
    });
    const code = `import { Button } from './B';\nimport { Button } from './B';\nexport const A = () => <Button />;`;
    const target = resolveTarget(project, '/p/A.tsx', code.indexOf('<Button') + 1);
    expect(target?.key).toBe('file:/p/B.tsx#Button');
  });
});

describe('PF-4 re-export cycles do not poison the cache', () => {
  it('gives the same answer regardless of scan order', () => {
    const files = {
      '/c/index.ts': `export * from './a';\nexport * from './b';`,
      '/c/a.ts': `export * from './index';`,
      '/c/b.tsx': `export const Foo = () => null;`,
      '/c/U1.tsx': `import { Foo } from './index';\nexport const U1 = () => <Foo />;`,
      '/c/U2.tsx': `import { Foo } from './a';\nexport const U2 = () => <Foo />;`,
    };
    expect(count(memoryProject(files), '/c/b.tsx', 'Foo', ['/c/U1.tsx', '/c/U2.tsx'])).toEqual([1, 1]);
    expect(count(memoryProject(files), '/c/b.tsx', 'Foo', ['/c/U2.tsx', '/c/U1.tsx'])).toEqual([1, 1]);
  });
});

describe('PF-5 directory specifiers', () => {
  it("resolves './Button/' and '.' to index files without double slashes", () => {
    const project = memoryProject({
      '/p/Button/index.tsx': `export function Button() { return null }`,
      '/p/A.tsx': `import { Button } from './Button/';\nexport const A = () => <Button />;`,
      '/p/Button/Inner.tsx': `import { Button } from '.';\nexport const I = () => <Button />;`,
    });
    expect(count(project, '/p/Button/index.tsx', 'Button', ['/p/A.tsx', '/p/Button/Inner.tsx'])).toEqual([1, 1]);
  });
});

describe('PF-6 unresolved relative imports are identified by path', () => {
  it('matches the same asset from different folders and not a different asset with the same specifier', () => {
    const project = memoryProject({
      '/p/a/A.tsx': `import { ReactComponent as Icon } from './icon.svg';\nexport const A = () => <Icon />;`,
      '/p/b/B.tsx': `import { ReactComponent as Icon } from './icon.svg';\nexport const B = () => <Icon />;`,
      '/p/c/C.tsx': `import { ReactComponent as Icon } from '../a/icon.svg';\nexport const C = () => <Icon />;`,
    });
    expect(count(project, '/p/a/A.tsx', 'Icon', ['/p/a/A.tsx', '/p/b/B.tsx', '/p/c/C.tsx'])).toEqual([1, 0, 1]);
  });
});

describe('PF-7 import casing differs from the file on disk', () => {
  it('canonicalises resolved paths so both spellings match', () => {
    const real = new Map([
      ['/p/components/button.tsx', '/p/components/Button.tsx'],
      ['/p/components/Button.tsx', '/p/components/Button.tsx'],
    ]);
    const files: Record<string, string> = {
      '/p/components/Button.tsx': `export function Button() { return null }`,
      '/p/A.tsx': `import { Button } from './components/button';\nexport const A = () => <Button />;`,
      '/p/B.tsx': `import { Button } from './components/Button';\nexport const B = () => <Button />;`,
    };
    // Simulates a case-insensitive file system.
    const exists = (p: string) => real.has(p) || p in files;
    const project = new ProjectIndex(
      { readFile: (p) => files[real.get(p) ?? p] },
      new ModuleResolver(exists, [], { canonicalize: (p) => real.get(p) ?? p }),
    );
    expect(count(project, '/p/components/Button.tsx', 'Button', ['/p/A.tsx', '/p/B.tsx'])).toEqual([1, 1]);
  });
});

describe('PF-8 nested transparent wrappers', () => {
  it('export default memo(forwardRef(Button)) keeps the identity of Button', () => {
    const project = memoryProject({
      '/p/Button.tsx': `function Button() { return null }\nexport default memo(forwardRef(Button));`,
      '/p/A.tsx': `import B from './Button';\nexport const A = () => <B />;`,
    });
    expect(count(project, '/p/Button.tsx', 'Button', ['/p/A.tsx'])).toEqual([1]);
  });
});

describe('PF-9 cursor on a shadowing inner declaration', () => {
  it('targets the inner component, not the import with the same name', () => {
    const code = `import { Button } from './ext';\nexport function Page() {\n  const Button = () => null;\n  return <Button />;\n}\nexport const Other = () => <Button />;`;
    const project = memoryProject({ '/p/ext.tsx': 'export const Button = () => null;', '/p/A.tsx': code });
    const target = resolveTarget(project, '/p/A.tsx', code.indexOf('const Button') + 7, 'Button');
    expect(target?.key).toMatch(/#inner:Button@/);
    const results = findUsagesInFile(project, '/p/A.tsx', target!);
    expect(results.map((r) => r.line)).toEqual([4]);
  });
});

describe('PF-10 / PF-13 tsconfig semantics', () => {
  it('uses the longest matching paths prefix', () => {
    const files = new Set(['/r/src/components/Button.tsx', '/r/src/ui/Button.tsx']);
    const resolver = new ModuleResolver((p) => files.has(p), [
      {
        dir: '/r',
        baseUrl: '/r',
        paths: [
          { pattern: '@/*', targets: ['/r/src/*'] },
          { pattern: '@/components/*', targets: ['/r/src/ui/*'] },
        ],
      },
    ]);
    expect(resolver.resolve('/r/src/App.tsx', '@/components/Button')).toBe('/r/src/ui/Button.tsx');
  });

  it('later entries of an extends array win', () => {
    const files: Record<string, string> = {
      '/r/tsconfig.json': '{ "extends": ["./a.json", "./b.json"] }',
      '/r/a.json': '{ "compilerOptions": { "paths": { "@a/*": ["a/*"] } } }',
      '/r/b.json': '{ "compilerOptions": { "paths": { "@b/*": ["b/*"] } } }',
    };
    expect(loadPathConfig('/r/tsconfig.json', (p) => files[p])?.paths.map((p) => p.pattern)).toEqual(['@b/*']);
  });

  it('does not rewrite commas inside strings', () => {
    expect(parseJsonc('{ "a": "x,]", "b": [1,], }')).toEqual({ a: 'x,]', b: [1] });
  });
});

describe('PF-11 line numbers match VS Code', () => {
  it('ignores U+2028 / U+2029 when counting lines', () => {
    const [usage] = analyzeFile(`import { Foo } from './f';\nconst s = "a b";\nconst x = <Foo />;`, '/a.tsx').usages;
    expect(usage.line).toBe(3);
  });

  it('counts CRLF and lone CR line endings', () => {
    const [usage] = analyzeFile(`import { Foo } from './f';\r\n\rconst x = <Foo />;`, '/a.tsx').usages;
    expect(usage.line).toBe(3);
    expect(usage.column).toBe(10);
  });
});

describe('PF-12 long values', () => {
  it('shortens long strings for display but keeps the full value and full source', () => {
    const long = 'M0 0 '.repeat(100);
    const [usage] = analyzeFile(`import { Icon } from './i';\nconst x = <Icon d="${long}" />;`, '/a.tsx').usages;
    expect(usage.props[0].display.length).toBeLessThan(80);
    expect(usage.props[0].value).toBe(JSON.stringify(long));
    expect(usage.source).toContain(long.trim());
  });
});

describe('PF-14 destructured exports', () => {
  it('export const { Button } = lib is an export of Button', () => {
    const project = memoryProject({
      '/p/ui.tsx': `const lib = {};\nexport const { Button } = lib;\nexport const Local = () => <Button />;`,
      '/p/A.tsx': `import { Button } from './ui';\nexport const A = () => <Button />;`,
    });
    expect(count(project, '/p/A.tsx', 'Button', ['/p/ui.tsx', '/p/A.tsx'])).toEqual([1, 1]);
  });
});

describe('PF-15 extension precedence', () => {
  it('prefers index.ts over index.tsx like tsc', () => {
    const files = new Set(['/p/c/index.ts', '/p/c/index.tsx']);
    expect(new ModuleResolver((p) => files.has(p)).resolve('/p/A.tsx', './c')).toBe('/p/c/index.ts');
  });
});

describe('PF-16 Flow files', () => {
  it('parses Flow-annotated .js files', () => {
    const result = analyzeFile(`// @flow\nimport { X } from './x';\ntype P = { a: string };\nexport const C = (p: P) => <X a={p.a} />;`, '/a.js');
    expect(result.parseError).toBeUndefined();
    expect(result.usages).toHaveLength(1);
  });
});

describe('PF-17 non-ASCII component names', () => {
  it('treats <Über> as a component and <div> / <my-el> as intrinsic', () => {
    const { usages } = analyzeFile(`import { Über } from './u';\nconst x = <div><Über /><my-el /></div>;`, '/a.tsx');
    expect(usages.map((u) => u.elementName)).toEqual(['Über']);
  });
});

describe('PF-S spread-only usages in the summary', () => {
  it('reports "maybe via spread" separately from "not set"', () => {
    const project = memoryProject({
      '/p/B.tsx': 'export const Button = () => null;',
      '/p/A.tsx': `import { Button } from './B';\nexport const A = (r) => <><Button variant="a" /><Button {...r} /><Button /></>;`,
    });
    const target = resolveTarget(project, '/p/A.tsx', 0, 'Button')!;
    const [variant] = summarizeProps(findUsagesInFile(project, '/p/A.tsx', target));
    expect(variant.values.map((v) => [v.value, v.count])).toEqual([
      ['"a"', 1],
      [NOT_SET, 1],
      [VIA_SPREAD, 1],
    ]);
  });
});
