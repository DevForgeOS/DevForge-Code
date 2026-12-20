/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

export type ToolGroup = 'workspace' | 'editor' | 'terminal' | 'git' | 'ui' | 'telemetry' | 'remote';

export interface ToolDefinition {
	readonly name: string;
	readonly group: ToolGroup;
	readonly description: string;
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

const str = { type: 'string' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };

function objectSchema(properties: Readonly<Record<string, unknown>>, required: readonly string[] = []): Readonly<Record<string, unknown>> {
	return { type: 'object', additionalProperties: false, properties, required };
}

export const TOOL_CATALOG: readonly ToolDefinition[] = [
	{ name: 'devforge_workspace_roots', group: 'workspace', description: 'List workspace roots the server will read. Call this before any file tool.', inputSchema: objectSchema({}) },
	{ name: 'devforge_text_search', group: 'workspace', description: 'Search file contents with a bounded result list. Do not read whole files to find a symbol.', inputSchema: objectSchema({ query: str, glob: str, maxResults: int }, ['query']) },
	{ name: 'devforge_document_symbols', group: 'workspace', description: 'Document symbols from the language server for one file.', inputSchema: objectSchema({ path: str }, ['path']) },
	{ name: 'devforge_workspace_symbols', group: 'workspace', description: 'Workspace symbol search across language servers.', inputSchema: objectSchema({ query: str }, ['query']) },
	{ name: 'devforge_go_to_definition', group: 'workspace', description: 'Go to definition at a 1-based line and character.', inputSchema: objectSchema({ path: str, line: int, character: int }, ['path', 'line', 'character']) },
	{ name: 'devforge_find_references', group: 'workspace', description: 'Find references at a 1-based line and character.', inputSchema: objectSchema({ path: str, line: int, character: int }, ['path', 'line', 'character']) },
	{ name: 'devforge_hover', group: 'workspace', description: 'Hover text at a 1-based position. Prefer this over reading the file.', inputSchema: objectSchema({ path: str, line: int, character: int }, ['path', 'line', 'character']) },
	{ name: 'devforge_list_open_editors', group: 'editor', description: 'List editors the operator currently has open.', inputSchema: objectSchema({}) },
	{ name: 'devforge_read_range', group: 'editor', description: 'Read an inclusive 1-based line range. Maximum 200 lines.', inputSchema: objectSchema({ path: str, startLine: int, endLine: int }, ['path', 'startLine', 'endLine']) },
	{ name: 'devforge_diagnostics', group: 'editor', description: 'Live diagnostics from vscode.languages.getDiagnostics.', inputSchema: objectSchema({ path: str }) },
	{ name: 'devforge_apply_edit', group: 'editor', description: 'Apply structured text edits. Positions are 1-based.', inputSchema: objectSchema({ edits: { type: 'array', items: objectSchema({ path: str, startLine: int, startCharacter: int, endLine: int, endCharacter: int, newText: str }, ['path', 'startLine', 'startCharacter', 'endLine', 'endCharacter', 'newText']) } }, ['edits']) },
	{ name: 'devforge_format_document', group: 'editor', description: 'Format one document with the active language formatter.', inputSchema: objectSchema({ path: str }, ['path']) },
	{ name: 'devforge_list_tasks', group: 'terminal', description: 'List VS Code tasks contributed by the workspace.', inputSchema: objectSchema({}) },
	{ name: 'devforge_run_task', group: 'terminal', description: 'Run a workspace task by label.', inputSchema: objectSchema({ label: str }, ['label']) },
	{ name: 'devforge_run_command', group: 'terminal', description: 'Run an allowlisted command inside a workspace root. Output is truncated.', inputSchema: objectSchema({ command: str, args: { type: 'array', items: str }, cwd: str, timeoutMs: int }, ['command', 'args']) },
	{ name: 'devforge_git_status', group: 'git', description: 'Git status for the workspace, via the VS Code git API when it is installed.', inputSchema: objectSchema({}) },
	{ name: 'devforge_git_diff', group: 'git', description: 'Git diff, optionally for one path and optionally staged.', inputSchema: objectSchema({ path: str, staged: bool }) },
	{ name: 'devforge_git_branch', group: 'git', description: 'Current git branch name.', inputSchema: objectSchema({}) },
	{ name: 'devforge_execute_command', group: 'ui', description: 'Run an allowlisted VS Code command. The call is written to the audit log.', inputSchema: objectSchema({ command: str, args: { type: 'array' } }, ['command']) },
	{ name: 'devforge_open_file', group: 'ui', description: 'Open and focus a file, optionally at a 1-based line.', inputSchema: objectSchema({ path: str, line: int }, ['path']) },
	{ name: 'devforge_reveal_pane', group: 'ui', description: 'Reveal a workbench pane: explorer, scm, debug, extensions, terminal, panel, or devforge.', inputSchema: objectSchema({ pane: { type: 'string', enum: ['explorer', 'scm', 'debug', 'extensions', 'terminal', 'panel', 'devforge'] } }, ['pane']) },
	{ name: 'devforge_audit_log', group: 'ui', description: 'Read the recent AI tool-call audit ring.', inputSchema: objectSchema({ limit: int }) },
	{ name: 'devforge.measurements.summary', group: 'telemetry', description: 'RBAC-enforced DevForgeOS measurements and optimization recommendations for self, org, or fleet.', inputSchema: objectSchema({ scope: { type: 'string', enum: ['self', 'org', 'fleet'] }, window: { type: 'string', enum: ['1h', '24h', '7d'] }, orgId: str }, ['scope', 'window']) },
	{ name: 'devforge.measurements.series', group: 'telemetry', description: 'Time-series measurement buckets for chat summaries.', inputSchema: objectSchema({ scope: { type: 'string', enum: ['self', 'org', 'fleet'] }, window: { type: 'string', enum: ['1h', '24h', '7d'] }, devspaceId: str }, ['scope', 'window']) },
	{ name: 'devforge.optimization.recommendations', group: 'telemetry', description: 'Idle and rightsizing candidates from DevForge-Server measurements.', inputSchema: objectSchema({ scope: { type: 'string', enum: ['self', 'org', 'fleet'] }, orgId: str, window: { type: 'string', enum: ['1h', '24h', '7d'] } }, ['scope']) },
	{ name: 'devforge.optimization.apply', group: 'telemetry', description: 'Apply a server-side RBAC-enforced idle-stop or rightsize action.', inputSchema: objectSchema({ devspaceId: str, action: { type: 'string', enum: ['stop_idle', 'rightsize'] }, cpuLimit: { type: 'number' }, memoryMiB: int }, ['devspaceId', 'action']) },
	{ name: 'devforge.remote.list', group: 'remote', description: 'List remote DevSpaces the signed-in DevForgeOS user may see.', inputSchema: objectSchema({}) },
	{ name: 'devforge.remote.connect', group: 'remote', description: 'Connect the local IDE to a remote DevSpace on the user\'s behalf.', inputSchema: objectSchema({ devspaceId: str }, ['devspaceId']) }
];

export const UI_COMMAND_ALLOWLIST = new Set([
	'workbench.action.files.save',
	'workbench.action.files.saveAll',
	'workbench.view.explorer',
	'workbench.view.scm',
	'workbench.view.debug',
	'workbench.view.extensions',
	'workbench.action.terminal.toggleTerminal',
	'workbench.action.terminal.focus',
	'workbench.action.togglePanel',
	'workbench.action.toggleSidebarVisibility',
	'workbench.action.closePanel',
	'editor.action.formatDocument',
	'devforge.mcp.focus'
]);

export const PANE_COMMANDS: Readonly<Record<string, string>> = {
	explorer: 'workbench.view.explorer',
	scm: 'workbench.view.scm',
	debug: 'workbench.view.debug',
	extensions: 'workbench.view.extensions',
	terminal: 'workbench.action.terminal.focus',
	panel: 'workbench.action.togglePanel',
	devforge: 'devforge.mcp.panel.focus'
};

export const COMMAND_ALLOWLIST = new Set(['git', 'rg', 'node', 'npm', 'npx', 'python', 'python3', 'go', 'cargo']);

export function toolByName(name: string): ToolDefinition | undefined {
	return TOOL_CATALOG.find(tool => tool.name === name);
}
