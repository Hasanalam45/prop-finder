import { describe, expect, it } from 'vitest';
import { normalizePath } from '../src/core/paths';
import { loadPathConfig, matchPattern, ModuleResolver, parseJsonc } from '../src/core/resolve';

describe('normalizePath', () => {
  it('uses forward slashes and lower-case drive letters', () => {
    expect(normalizePath('C:\\Work\\app\\..\\src\\A.tsx')).toBe('c:/Work/src/A.tsx');
    expect(normalizePath('/home/me/./app')).toBe('/home/me/app');
  });
});

describe('ModuleResolver', () => {
  const files = new Set([
    '/app/src/Button.tsx',
    '/app/src/ui/index.ts',
    '/app/src/legacy.js',
    '/app/src/lib/util.ts',
  ]);
  const resolver = new ModuleResolver((p) => files.has(p), [
    { dir: '/app', baseUrl: '/app/src', paths: [{ pattern: '~/*', targets: ['/app/src/*'] }] },
  ]);

  it.each([
    ['./Button', '/app/src/Button.tsx'],
    ['./Button.tsx', '/app/src/Button.tsx'],
    ['./Button.js', '/app/src/Button.tsx'],
    ['./ui', '/app/src/ui/index.ts'],
    ['./legacy', '/app/src/legacy.js'],
    ['../src/lib/util', '/app/src/lib/util.ts'],
    ['~/ui', '/app/src/ui/index.ts'],
    ['lib/util', '/app/src/lib/util.ts'],
  ])('resolves %s', (source, expected) => {
    expect(resolver.resolve('/app/src/App.tsx', source)).toBe(expected);
  });

  it('returns undefined for external packages and missing files', () => {
    expect(resolver.resolve('/app/src/App.tsx', 'react')).toBeUndefined();
    expect(resolver.resolve('/app/src/App.tsx', './Nope')).toBeUndefined();
  });

  it('only applies path configs to files beneath them', () => {
    expect(resolver.resolve('/elsewhere/App.tsx', '~/ui')).toBeUndefined();
  });
});

describe('tsconfig handling', () => {
  it('matches single-star path patterns', () => {
    expect(matchPattern('@/*', '@/components/Button')).toBe('components/Button');
    expect(matchPattern('@ui', '@ui')).toBe('');
    expect(matchPattern('@/*', 'react')).toBeUndefined();
  });

  it('parses comments and trailing commas but not inside strings', () => {
    expect(parseJsonc('{ // c\n "a": "http://x/*y*/", /* c */ "b": [1,2,], }')).toEqual({ a: 'http://x/*y*/', b: [1, 2] });
  });

  it('follows relative extends and resolves paths against the declaring config', () => {
    const files: Record<string, string> = {
      '/repo/app/tsconfig.json': '{ "extends": "../tsconfig.base", "compilerOptions": { "strict": true } }',
      '/repo/tsconfig.base.json': '{ "compilerOptions": { "baseUrl": "./packages", "paths": { "@x/*": ["x/src/*"] } } }',
    };
    const config = loadPathConfig('/repo/app/tsconfig.json', (p) => files[p]);
    expect(config).toEqual({
      dir: '/repo/app',
      baseUrl: '/repo/packages',
      paths: [{ pattern: '@x/*', targets: ['/repo/packages/x/src/*'] }],
    });
  });

  it('returns undefined for configs without baseUrl or paths', () => {
    expect(loadPathConfig('/a/tsconfig.json', () => '{ "compilerOptions": {} }')).toBeUndefined();
  });
});
