/**
 * Tree views: "Usages" (free) and "Prop Values" (Pro).
 */
import * as vscode from 'vscode';
import { PRO_LAUNCHED } from './launch';
import { isPseudoValue, NOT_SET, type PropSummary, type SearchTarget, summarizeProps, type UsageResult } from './core/search';

export const OPEN_LOCATION_COMMAND = 'propFinder.openLocation';

/** Workspace-relative path for display. */
function relative(file: string): string {
  return vscode.workspace.asRelativePath(vscode.Uri.file(file), true);
}

/** A tree item that opens a usage in the editor. */
function usageItem(result: UsageResult, label: string, description: string): vscode.TreeItem {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.description = description;
  item.iconPath = new vscode.ThemeIcon('symbol-field');
  const tooltip = new vscode.MarkdownString();
  // appendText escapes Markdown, so odd file names can't inject formatting.
  tooltip.appendText(`${relative(result.file)}:${result.line}\n`);
  // The full opening tag (the tree label shortens long values). Break any ``` so it can't close the fence.
  tooltip.appendCodeblock(result.source.replace(/```/g, '``​`'), 'tsx');
  item.tooltip = tooltip;
  item.command = {
    command: OPEN_LOCATION_COMMAND,
    title: 'Open Usage',
    arguments: [result.file, result.line, result.column],
  };
  return item;
}

function noticeItem(label: string, tooltip: string, command?: vscode.Command, icon = 'info'): vscode.TreeItem {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.tooltip = tooltip;
  item.iconPath = new vscode.ThemeIcon(icon);
  item.command = command;
  return item;
}

/** Everything the views need to render one search. */
export interface SearchOutcome {
  target: SearchTarget;
  results: UsageResult[];
  scannedFiles: number;
  totalFiles: number;
  truncated: boolean;
  unparseableFiles: number;
  /** Files analysed without scope information (duplicate declarations mid-edit). */
  degradedFiles: number;
}

// ---------------------------------------------------------------------------
// Usages view
// ---------------------------------------------------------------------------

type UsageNode =
  | { type: 'notice'; item: vscode.TreeItem }
  | { type: 'file'; file: string; results: UsageResult[] }
  | { type: 'usage'; result: UsageResult };

export class UsagesProvider implements vscode.TreeDataProvider<UsageNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  outcome?: SearchOutcome;

  set(outcome: SearchOutcome | undefined) {
    this.outcome = outcome;
    this.changed.fire();
  }

  getTreeItem(node: UsageNode): vscode.TreeItem {
    if (node.type === 'notice') return node.item;
    if (node.type === 'file') {
      const item = new vscode.TreeItem(relative(node.file), vscode.TreeItemCollapsibleState.Expanded);
      item.resourceUri = vscode.Uri.file(node.file);
      item.iconPath = vscode.ThemeIcon.File;
      item.description = `${node.results.length} usage${node.results.length === 1 ? '' : 's'}`;
      return item;
    }
    const r = node.result;
    return usageItem(r, r.propsText || '(no props)', `line ${r.line}`);
  }

  getChildren(node?: UsageNode): UsageNode[] {
    if (!this.outcome) return [];
    if (node?.type === 'file') return node.results.map((result) => ({ type: 'usage', result }));
    if (node) return [];

    const roots: UsageNode[] = [];
    const { truncated, scannedFiles, totalFiles, results, target } = this.outcome;
    if (truncated) {
      roots.push({
        type: 'notice',
        item: PRO_LAUNCHED
          ? noticeItem(
              `Free tier: scanned ${scannedFiles} of ${totalFiles} files`,
              'Prop Finder Free fully supports workspaces with fewer than 50 source files. Prop Finder Pro removes the limit.',
              { command: 'propFinder.enterLicense', title: 'Enter License Key' },
              'warning',
            )
          : noticeItem(
              `Partial results: scanned ${scannedFiles} of ${totalFiles} files`,
              'Prop Finder currently supports workspaces with fewer than 50 source files. The file you searched from is always included.',
              undefined,
              'warning',
            ),
      });
    }
    if (results.length === 0) {
      roots.push({ type: 'notice', item: noticeItem(`No JSX usages of ${target.displayName} found`, target.key) });
      return roots;
    }
    const byFile = new Map<string, UsageResult[]>();
    for (const r of results) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
    for (const [file, fileResults] of byFile) roots.push({ type: 'file', file, results: fileResults });
    return roots;
  }
}

// ---------------------------------------------------------------------------
// Prop value summary view (Pro)
// ---------------------------------------------------------------------------

type SummaryNode =
  | { type: 'prop'; summary: PropSummary }
  | { type: 'value'; prop: string; value: PropSummary['values'][number] }
  | { type: 'usage'; result: UsageResult };

export class PropSummaryProvider implements vscode.TreeDataProvider<SummaryNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private summaries: PropSummary[] = [];
  private enabled = false;

  /** Shows a summary; `enabled` is false for free users, so the Pro welcome content shows instead. */
  set(results: UsageResult[] | undefined, enabled: boolean) {
    this.enabled = enabled;
    this.summaries = results && enabled ? summarizeProps(results) : [];
    this.changed.fire();
  }

  getTreeItem(node: SummaryNode): vscode.TreeItem {
    if (node.type === 'prop') {
      const { summary } = node;
      const distinct = summary.values.filter((v) => !isPseudoValue(v.value)).length;
      const item = new vscode.TreeItem(summary.prop, vscode.TreeItemCollapsibleState.Collapsed);
      item.iconPath = new vscode.ThemeIcon('symbol-property');
      item.description = `${distinct} distinct value${distinct === 1 ? '' : 's'} · passed in ${summary.usedIn} usage${summary.usedIn === 1 ? '' : 's'}`;
      item.tooltip = summary.values.map((v) => `${v.value}: ${v.count} time${v.count === 1 ? '' : 's'}`).join('\n');
      return item;
    }
    if (node.type === 'value') {
      const { value } = node;
      const item = new vscode.TreeItem(value.value, vscode.TreeItemCollapsibleState.Collapsed);
      item.iconPath = new vscode.ThemeIcon(value.value === NOT_SET ? 'circle-slash' : isPseudoValue(value.value) ? 'question' : 'symbol-constant');
      item.description = `${value.count} time${value.count === 1 ? '' : 's'}`;
      item.tooltip = `${node.prop}=${value.value} is used ${value.count} time${value.count === 1 ? '' : 's'}. Expand to see where.`;
      return item;
    }
    const r = node.result;
    return usageItem(r, `${relative(r.file)}:${r.line}`, r.propsText);
  }

  getChildren(node?: SummaryNode): SummaryNode[] {
    if (!this.enabled) return [];
    if (!node) return this.summaries.map((summary) => ({ type: 'prop', summary }));
    if (node.type === 'prop') return node.summary.values.map((value) => ({ type: 'value', prop: node.summary.prop, value }));
    if (node.type === 'value') return node.value.usages.map((result) => ({ type: 'usage', result }));
    return [];
  }
}
