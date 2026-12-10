import { describe, expect, it } from 'vitest';
import { analyzeFile, formatProps, pluginsFor } from '../src/core/analyze';

describe('analyzeFile: props', () => {
  /** Props of the <X> element in `jsx` (nested elements in props are separate usages). */
  const usageProps = (jsx: string) => {
    const { usages } = analyzeFile(`import { X } from './x';\nconst a = ${jsx};`, '/a.tsx');
    const x = usages.find((u) => u.elementName === 'X');
    expect(x).toBeDefined();
    return x!.props;
  };

  it('formats string, boolean, expression, literal and spread props', () => {
    const props = usageProps('<X variant="primary" size=\'lg\' disabled count={3} onClick={() => go(1)} {...rest} />');
    expect(formatProps(props)).toBe('variant="primary" size="lg" disabled count={3} onClick={() => go(1)} {...rest}');
    expect(props.map((p) => p.kind)).toEqual(['string', 'string', 'boolean', 'literal', 'expression', 'spread']);
  });

  it('normalises equivalent string forms to the same value', () => {
    const values = ['"a"', '{"a"}', "{'a'}", '{`a`}'].map((v) => usageProps(`<X v=${v} />`)[0].value);
    expect(new Set(values)).toEqual(new Set(['"a"']));
  });

  it('collapses whitespace in multi-line expressions', () => {
    const [prop] = usageProps('<X style={{\n  color: "red",\n  margin: 0\n}} />');
    expect(prop.display).toBe('style={{ color: "red", margin: 0 }}');
  });

  it('marks JSX-valued props as elements and skips empty expressions', () => {
    const props = usageProps('<X icon={<Icon />} a={/* nothing */} />');
    expect(props).toHaveLength(1);
    expect(props[0]).toMatchObject({ name: 'icon', kind: 'element', display: 'icon={<Icon />}' });
  });
});

describe('analyzeFile: usages and bindings', () => {
  it('ignores intrinsic elements but keeps member expressions', () => {
    const { usages } = analyzeFile(
      `import { motion } from 'framer-motion';\nimport * as UI from './ui';\nconst a = <div><UI.Button /><motion.div /></div>;`,
      '/a.tsx',
    );
    expect(usages.map((u) => u.elementName)).toEqual(['UI.Button', 'motion.div']);
    expect(usages[0]).toMatchObject({ ref: { kind: 'import', source: './ui', imported: '*' }, members: ['Button'] });
  });

  it('records 1-based lines and both tag name ranges', () => {
    const code = `import { X } from './x';\n\nconst a = <X>hi</X>;`;
    const [usage] = analyzeFile(code, '/a.tsx').usages;
    expect(usage.line).toBe(3);
    expect(usage.nameRanges.map(([s, e]) => code.slice(s, e))).toEqual(['X', 'X']);
  });

  it('distinguishes imports, top-level and nested bindings', () => {
    const { usages } = analyzeFile(
      `import Def from './d';\nfunction Top() { return null }\nfunction Page() { const Inner = () => null; return <><Def /><Top /><Inner /><Missing /></>; }`,
      '/a.tsx',
    );
    expect(usages.map((u) => u.ref.kind)).toEqual(['import', 'local', 'inner', 'global']);
  });

  it('collects exports, re-exports and export *', () => {
    const { exports, starExports } = analyzeFile(
      [
        `import Imported from './imp';`,
        `export function A() {}`,
        `export const B = () => null, C = 1;`,
        `const D = 1; export { D as DD, Imported };`,
        `export { E as EE, default as F } from './e';`,
        `export * as NS from './ns';`,
        `export * from './star';`,
        `export default memo(A);`,
      ].join('\n'),
      '/a.ts',
    );
    expect(Object.fromEntries(exports)).toEqual({
      A: { kind: 'local', name: 'A' },
      B: { kind: 'local', name: 'B' },
      C: { kind: 'local', name: 'C' },
      DD: { kind: 'local', name: 'D' },
      Imported: { kind: 'reexport', source: './imp', imported: 'default' },
      EE: { kind: 'reexport', source: './e', imported: 'E' },
      F: { kind: 'reexport', source: './e', imported: 'default' },
      NS: { kind: 'reexport', source: './ns', imported: '*' },
      default: { kind: 'local', name: 'A' },
    });
    expect(starExports).toEqual(['./star']);
  });

  it('parses TypeScript generics in .ts files without JSX conflicts', () => {
    const result = analyzeFile(`const x = <string>someValue; export const y = x;`, '/a.ts');
    expect(result.parseError).toBeUndefined();
    expect(pluginsFor('/a.ts')).not.toContain('jsx');
    expect(pluginsFor('/a.jsx')).toContain('jsx');
  });

  it('survives syntax errors without throwing', () => {
    expect(() => analyzeFile('const = <<<', '/broken.tsx')).not.toThrow();
  });
});
