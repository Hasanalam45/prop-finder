# Prop Finder

**See every place a React component is used, and the exact props passed at each one, in a single click.**

Put your cursor on `<Button>`, press **Shift+Alt+U**, and get every usage in your workspace with its file, line and props. Click one to jump straight to it.

[SCREENSHOT/GIF PLACEHOLDER — I will add this manually]

---

## Quick start

1. Install **Prop Finder** from the Extensions view (`Ctrl+Shift+X`; search for "Prop Finder").
2. Open any `.jsx`, `.tsx`, `.js` or `.ts` file.
3. Put your cursor on a component name. Any of these works:
   - a JSX tag: `<Button variant="primary">`, `</Button>` or `<UI.Button>`
   - the component's declaration: `export function Button(…)`
   - its import: `import { Button } from './ui'`

   You can also select the name instead.
4. Run **Find Component Usages** in any of these ways:
   - **Right-click** → *Find Component Usages*
   - **Command Palette** (`Ctrl+Shift+P`, or `Cmd+Shift+P` on macOS) → *Prop Finder: Find Component Usages*
   - **Keyboard:** `Shift+Alt+U` (`Cmd+Alt+U` on macOS)
5. The **Prop Finder** panel opens in the Activity Bar. Results are grouped by file, and each shows its line number and props:

   ```
   USAGES — Button · 4 in 3 files
   ▾ src/App.tsx                                  2 usages
       variant="primary" size="lg"                line 7
       variant="ghost" disabled onClick={() => go()}   line 10
   ▾ src/pages/Settings.tsx                       1 usage
       variant="primary" {...rest}                line 8
   ▾ src/pages/Checkout.tsx                       1 usage
       variant="danger" size="sm"                 line 42
   ```

   Click any result to open the file at that line. Hover over a result to see the full tag. Use the ↻ and ✕ buttons in the panel title to refresh or clear the results.

## Why Prop Finder

Text search for `Button` returns imports, comments, types and every other `Button` in the project, and it can't show you what's passed to each one. VS Code's Find All References lists locations, not props. Prop Finder parses your code and follows the imports. It finds the JSX usages of *that* component and shows the props passed at each one. So before you change a prop or delete a variant, you can see exactly what's in use.

## What it matches

Prop Finder follows imports, not names:

| Found ✅ | Not matched ❌ |
| --- | --- |
| `import { Button } from './components'` through barrel files | a different `Button` from another folder |
| `import { Button as Btn } from '@/components/Button'` (renames and tsconfig/jsconfig path aliases) | `Button` from `@mui/material` or any other package |
| `import * as UI from './ui'` → `<UI.Button>` | a local variable named `Button` that shadows the import |
| `import Fancy from './Button'` (default export, any local name) | HTML tags like `<button>` |
| `export default memo(forwardRef(Button))` | |
| usages inside the file that declares the component | |

Props are shown the way you wrote them: `variant="primary"`, `disabled`, `count={3}`, `onClick={() => go()}`, `{...rest}`. Long values are shortened in the list; hover over a usage to see the full tag. Unsaved changes in open editors are included.

## Workspace size

Prop Finder fully supports workspaces with **fewer than 50** JavaScript/TypeScript source files. In larger workspaces it scans 49 of them: the file you searched from, then the rest in path order. The panel marks those results as partial.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `propFinder.include` | `**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}` | Files to scan |
| `propFinder.exclude` | `**/{node_modules,dist,build,out,.next,.nuxt,.turbo,.cache,coverage,.git}/**` | Files and folders to skip |
| `propFinder.maxFileSizeKB` | `512` | Skip larger files, such as bundles and generated code |

## Limitations

- **Static analysis only.** Components chosen at runtime (`const C = cond ? A : B; <C />`) and `React.createElement` calls aren't tracked.
- **Monorepo packages** imported by package name (`@acme/ui`) are matched by name, unless a tsconfig/jsconfig `paths` entry points to their source.
- **`children`** isn't listed as a prop; only JSX attributes are.
- **Local folders only.** Workspaces on virtual file systems (such as vscode.dev) aren't supported.

## Feature requests

Found a bug or want something added? Email [devnolan.co@gmail.com](mailto:devnolan.co@gmail.com). New features are planned around what people ask for.

## License

[MIT](LICENSE)
