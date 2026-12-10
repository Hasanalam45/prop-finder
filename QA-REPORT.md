# Prop Finder QA report

**Date:** 2026-09-24 · **Version:** 1.0.0 · **Result:** ✅ all 20 confirmed defects fixed; 75/75 automated tests pass

## 1. Scope and method

| Method | What was covered |
| --- | --- |
| Code review | Every file in `src/`, `package.json` contributions, README |
| Adversarial probing | About 60 scenarios in scratch vitest files against `src/core` and `src/license.ts` |
| Extension harness | The real `src/extension.ts`, bundled against a mock `vscode` API, driven through commands, config changes, and edits |
| Build checks | `tsc --noEmit`, esbuild production bundle, activation smoke test of `dist/extension.js`, `vsce package` |

## 2. Automated test suite (75 tests)

| File | Tests | Covers |
| --- | --- | --- |
| `tests/analyze.test.ts` | 10 | Prop formatting and normalisation, intrinsic vs component tags, binding kinds, export collection, TS/JSX plugin choice, syntax errors |
| `tests/resolve.test.ts` | 15 | Relative, index, `.js`→`.tsx`, and `paths`/`baseUrl` resolution; config scoping; JSONC; `extends` |
| `tests/search.test.ts` | 17 | End-to-end matching on the `sample-app` fixture (barrels, aliases, renames, namespaces, shadowing, external packages, default exports), target detection from declarations, aliases, closing tags and selections, the summary, the free-tier limit |
| `tests/license.test.ts` | 13 | Gumroad request shape, 24 h cache, refunds, 404s, offline grace, 5xx, placeholder guard, stalled body timeout, cache failures, subscription states, clock skew, proxy errors |
| `tests/regressions.test.ts` | 20 | One or more tests per defect below |

## 3. Defects found and fixed

| # | Severity | Defect | Fix |
| --- | --- | --- | --- |
| PF-1 | 🔴 Critical | One file with a duplicate declaration (e.g. an auto-import added twice while editing) made **every** search fail | Scope-analysis errors are caught. That file is analysed in a degraded mode that still finds usages, and the view reports it |
| PF-2 | 🟠 High | Correcting a license key quickly while a check was running was ignored, so a valid key stayed "invalid" | Refresh generations: only the newest key's result is applied, and stale error messages are suppressed |
| PF-3 | 🟡 Medium | The license timeout didn't cover reading the response body, so a stalled response blocked licensing until reload | The timeout now covers the whole exchange |
| PF-4 | 🟡 Medium | Circular `export *` barrels cached partial answers, so results depended on file order | Results computed while a cycle was cut short are no longer cached |
| PF-5 | 🟡 Medium | `import './Button/'` produced a `//` path and was missed; `'.'` could resolve to a sibling file | Trailing-slash, `.` and `..` specifiers only resolve to directory index files |
| PF-6 | 🟡 Medium | Unresolved relative imports (e.g. `./icon.svg`) were keyed by their text, so two different SVGs matched each other and the same SVG via `../` didn't | Keyed by absolute path instead |
| PF-7 | 🟡 Medium | On Windows/macOS, `./button` vs `Button.tsx` was treated as two components | Resolved, workspace, and editor paths are canonicalised to on-disk casing (`realpath.native`) |
| PF-8 | 🟡 Medium | `export default memo(forwardRef(Button))` lost the component's identity | Nested transparent wrappers are unwrapped |
| PF-9 | 🟢 Low-med | Cursor on a local declaration that shadows an import searched the import | Nested-scope declarations and references are recorded; the cursor targets the right binding |
| PF-10 | 🟢 Low-med | tsconfig `paths` used the first match, not the longest prefix like tsc | Longest-prefix match wins; baseUrl is the fallback |
| PF-11 | 🟢 Low | Line numbers were off after U+2028/U+2029 characters | Lines are computed like VS Code (`\n`, `\r\n`, `\r` only) |
| PF-12 | 🟢 Low | Long string props (SVG paths, Tailwind classes) weren't shortened; the hover didn't show the full element | Display is shortened; the hover shows the full opening tag |
| PF-13 | 🟢 Low | `extends: [a, b]`: only `a` was used (tsc uses the later one) | Full `extends` arrays; later entries win |
| PF-14 | 🟢 Low | `export const { Button } = lib` wasn't recognised as an export | Destructured exports are collected |
| PF-15 | 🟢 Low | `index.tsx` was preferred over `index.ts` (the reverse of tsc) | Extension order matches tsc |
| PF-16 | 🟢 Low | Flow-annotated `.js` files couldn't be parsed | Automatic Flow fallback (Flow first when `@flow` is present) |
| PF-17 | 🟢 Low | `<Über>` and other non-ASCII component names were ignored | Same intrinsic-tag rule as React's JSX transform |
| PF-18 | 🟢 Low | License edge cases: scheduled subscription cancellations revoked access early; clock skew denied offline grace; proxy errors said "connect to the internet" | Each fixed, with tests |
| PF-19 | 🟢 Low | Every keystroke in *any* file (logs, CSVs) stored a full copy of its text | Only supported, dirty, size-capped JS/TS documents are copied |
| PF-20 | 🟢 Low | Placeholder IDs could be published | `npm run publish` runs `scripts/check-release.mjs`, which blocks until they're set; the runtime refuses to call Gumroad with the placeholder product ID |

**Also hardened.**
- **Searches:** overlapping searches can't overwrite newer results, and progress reporting now reaches 100%.
- **Pro activation:** it re-runs a search that was cut short by the free tier.
- **Hovers:** content is escaped in hovers.
- **tsconfig parsing:** the JSONC parser no longer touches commas inside strings.
- **Keybinding:** changed to Shift+Alt+U, because Ctrl+Alt+U is AltGr+U on many European keyboard layouts.
- **Workspace types:** virtual workspaces are declared unsupported and untrusted workspaces supported.
- **License key location:** the extension warns when a workspace-level license key overrides the user's key.
- **Summary view:** it now separates `(not set)` from `(maybe via spread)`.

## 4. Known limitations (accepted, documented in the README)

- Static analysis only: `const C = cond ? A : B; <C/>`, `React.createElement`, and HOC factories aren't tracked.
- Workspace packages imported by package name are treated as external unless tsconfig `paths` maps them.
- `package.json` `exports`/`imports` maps aren't read.
- Ambiguous `export *` names: the first match wins.
- `children` isn't listed as a prop.
- Parsing runs on the extension host thread. It yields every few files, but on 10k+ file monorepos the first search can take a while.

## 5. Assessment: implementation and plan

**Architecture: sound.**
- The pure core (`src/core`) is separated from the VS Code layer, which made 95% of the logic unit-testable.
- It also made every defect above reproducible in a test before fixing.
- Canonical component keys are the right abstraction; every matching fix was local to one resolver function.

**Plan: validated.**
- The free-tier limit (fewer than 50 files) is fair: it's enough for evaluation and small projects.
- The Pro summary view is a clear upgrade that's hard to replicate by hand.
- No backend and no running costs, as intended.

**Risk to watch:** performance on very large monorepos, since there's no persistent index yet. See roadmap item 6.

## 6. Recommended features (roadmap)

| Priority | Feature | Tier | Why |
| --- | --- | --- | --- |
| 1 | **CodeLens "12 usages"** above each component declaration | Free | Shows the product's value in-place, which drives discovery and upgrades |
| 2 | **Unused props and variants.** Compare the TS props type (`variant: 'primary' \| 'ghost' \| 'danger'`) with actual usage and flag values never used | Pro | Unique, high-value design-system cleanup; builds directly on the summary |
| 3 | **Filter by value.** Click `variant="danger"` to list only those call sites; a search box in the Usages view | Free/Pro | Answers "where do we use the danger button?" in one click |
| 4 | **Export report** of usages and value summary to Markdown/CSV/JSON | Pro | For design-system audits and PR descriptions |
| 5 | **Rename or replace a prop across all usages** (preview as a WorkspaceEdit) | Pro | Turns insight into action; codemods are a strong paid feature |
| 6 | **Persistent incremental index** in a worker thread, plus monorepo package resolution via `package.json` workspaces and `exports` | Pro (large repos) | Needed for big monorepos, which are also the customers most likely to pay |
| 7 | **`@deprecated` audit.** List every usage of components or props marked `@deprecated` in JSDoc | Pro | Migration tracking |
| 8 | **CLI / CI version** of the same core (`prop-audit`), e.g. fail CI when a deprecated variant is used | New product | Reuses the engine as a third product for the brand |
