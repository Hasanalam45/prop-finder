# Changelog

## 1.0.0

First release.

- **Find Component Usages** from the editor right-click menu, the Command Palette or `Shift+Alt+U` (`Cmd+Alt+U` on macOS).
- Import-aware matching: follows barrel files, re-exports, renamed imports, namespace imports, default exports and tsconfig/jsconfig path aliases, and ignores same-named components from other modules.
- Usages view showing every call site, grouped by file, with the props passed at each. Click a usage to jump to it.
- Includes unsaved editor changes; supports JavaScript, TypeScript, JSX, TSX and Flow files.
