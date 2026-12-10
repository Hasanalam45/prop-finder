// Fails publishing while release placeholders are still in place.
//   node scripts/check-release.mjs     (run by `npm run publish`)
// The Gumroad product id is only required once PRO_LAUNCHED is true (src/launch.ts).
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const problems = [];

const pkg = JSON.parse(read('package.json'));
if (/PLACEHOLDER/.test(pkg.publisher)) problems.push('package.json: set "publisher" to your VS Code Marketplace publisher id');
if (/PLACEHOLDER/.test(JSON.stringify([pkg.repository, pkg.bugs, pkg.homepage]))) {
  problems.push('package.json: replace PLACEHOLDER-USERNAME in repository / bugs / homepage');
}
if (/PLACEHOLDER/.test(read('README.md'))) problems.push('README.md: replace the PLACEHOLDER links / screenshot note');
if (/<YOUR NAME OR BRAND>/.test(read('LICENSE'))) problems.push('LICENSE: fill in the copyright holder');

if (/PRO_LAUNCHED\s*=\s*true/.test(read('src/launch.ts')) && /GUMROAD_PRODUCT_ID = 'REPLACE_WITH/.test(read('src/license.ts'))) {
  problems.push('src/license.ts: set GUMROAD_PRODUCT_ID (required because PRO_LAUNCHED is true)');
}

if (problems.length) {
  console.error('Release blocked:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}
console.log('Release checks passed.');
