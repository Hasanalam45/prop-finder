// Bundles the extension into a single CommonJS file (dist/extension.js), the
// recommended setup for VS Code extensions: faster activation, smaller .vsix,
// and no node_modules shipped.
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const ctx = await esbuild.context({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outfile: 'dist/extension.js',
  // Provided by VS Code at runtime.
  external: ['vscode'],
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'info',
  plugins: [
    {
      // Emits the markers the "npm: watch" task's problem matcher waits for.
      name: 'watch-markers',
      setup(build) {
        build.onStart(() => {
          if (watch) console.log('[watch] build started');
        });
        build.onEnd(() => {
          if (watch) console.log('[watch] build finished');
        });
      },
    },
  ],
});

if (watch) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
