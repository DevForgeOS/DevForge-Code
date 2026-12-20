/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { AuditLog } from '../audit/ringBuffer.ts';
import type { DevForgeHost, TextEdit } from '../host/contract.ts';
import { PathEscapeError, narrowRoots, resolveInsideRoots } from '../host/pathGuard.ts';
import { DevForgeServerError, type MeasurementScope, type MeasurementWindow, type OptimizeAction } from '../remote/serverClient.ts';
import type { RemoteBridge } from '../remote/remoteSession.ts';
import { COMMAND_ALLOWLIST, PANE_COMMANDS, TOOL_CATALOG, UI_COMMAND_ALLOWLIST, toolByName, type ToolGroup } from './catalog.ts';

export interface ToolCallResult {
	readonly content: readonly { type: 'text'; text: string }[];
	readonly structuredContent: unknown;
	readonly isError: boolean;
}

export interface DispatchRequest {
	readonly host: DevForgeHost;
	readonly groups: ReadonlySet<ToolGroup>;
	readonly audit: AuditLog;
	readonly client: string;
	readonly workspaceClaim?: string;
	readonly name: string;
	readonly args: unknown;
	readonly callerToken?: string;
	readonly remote?: RemoteBridge;
}

const MAX_RANGE_LINES = 200;
const MAX_EDITS = 20;
const MAX_TEXT = 24_000;

export async function dispatchTool(request: DispatchRequest): Promise<ToolCallResult> {
	const tool = toolByName(request.name);
	const args = asRecord(request.args);
	const summary = summarize(request.args);
	if (!tool) {
		return finish(request, summary, false, { error: `unknown tool ${request.name}` });
	}
	if (!request.groups.has(tool.group)) {
		return finish(request, summary, false, { error: `tool group ${tool.group} is disabled` });
	}
	try {
		const roots = tool.group === 'telemetry' || tool.group === 'remote'
			? []
			: narrowRoots(await request.host.roots(), request.workspaceClaim);
		const value = await runTool(request, roots, args);
		return finish(request, summary, true, value);
	} catch (err) {
		const message = err instanceof Error ? err.message : 'tool failed';
		return finish(request, summary, false, { error: message });
	}
}

export function listVisibleTools(groups: ReadonlySet<ToolGroup>): typeof TOOL_CATALOG {
	return TOOL_CATALOG.filter(tool => groups.has(tool.group));
}

async function runTool(request: DispatchRequest, roots: readonly string[], args: Record<string, unknown>): Promise<unknown> {
	const host = request.host;
	switch (request.name) {
		case 'devforge_workspace_roots':
			return { roots };
		case 'devforge_text_search':
			return { hits: await host.textSearch(requiredString(args, 'query'), optionalString(args, 'glob'), clampInt(args.maxResults, 40, 1, 100)) };
		case 'devforge_document_symbols':
			return { symbols: await host.documentSymbols(resolveInsideRoots(requiredString(args, 'path'), roots)) };
		case 'devforge_workspace_symbols':
			return { symbols: await host.workspaceSymbols(requiredString(args, 'query')) };
		case 'devforge_go_to_definition':
			return { locations: await host.definition(resolveInsideRoots(requiredString(args, 'path'), roots), requiredInt(args, 'line'), requiredInt(args, 'character')) };
		case 'devforge_find_references':
			return { locations: await host.references(resolveInsideRoots(requiredString(args, 'path'), roots), requiredInt(args, 'line'), requiredInt(args, 'character')) };
		case 'devforge_hover':
			return { hover: await host.hover(resolveInsideRoots(requiredString(args, 'path'), roots), requiredInt(args, 'line'), requiredInt(args, 'character')) };
		case 'devforge_list_open_editors':
			return { editors: await host.openEditors() };
		case 'devforge_read_range': {
			const startLine = requiredInt(args, 'startLine');
			const endLine = requiredInt(args, 'endLine');
			if (endLine < startLine || endLine - startLine + 1 > MAX_RANGE_LINES) {
				throw new Error(`range must be 1 to ${MAX_RANGE_LINES} lines`);
			}
			return host.readRange(resolveInsideRoots(requiredString(args, 'path'), roots), startLine, endLine);
		}
		case 'devforge_diagnostics': {
			const file = optionalString(args, 'path');
			return { diagnostics: await host.diagnostics(file ? resolveInsideRoots(file, roots) : undefined) };
		}
		case 'devforge_apply_edit':
			return host.applyEdit(parseEdits(args.edits, roots));
		case 'devforge_format_document':
			return host.formatDocument(resolveInsideRoots(requiredString(args, 'path'), roots));
		case 'devforge_list_tasks':
			return { tasks: await host.listTasks() };
		case 'devforge_run_task':
			return host.runTask(requiredString(args, 'label'));
		case 'devforge_run_command':
			return runBoundedCommand(host, roots, args);
		case 'devforge_git_status':
			return host.gitStatus();
		case 'devforge_git_diff': {
			const file = optionalString(args, 'path');
			return host.gitDiff(file ? resolveInsideRoots(file, roots) : undefined, args.staged === true);
		}
		case 'devforge_git_branch':
			return host.gitBranch();
		case 'devforge_execute_command': {
			const command = requiredString(args, 'command');
			if (!UI_COMMAND_ALLOWLIST.has(command)) {
				throw new Error('command is not allowlisted');
			}
			return host.executeCommand(command, Array.isArray(args.args) ? args.args : []);
		}
		case 'devforge_open_file': {
			const line = args.line === undefined ? undefined : requiredInt(args, 'line');
			return host.openFile(resolveInsideRoots(requiredString(args, 'path'), roots), line);
		}
		case 'devforge_reveal_pane': {
			const pane = requiredString(args, 'pane');
			if (!PANE_COMMANDS[pane]) {
				throw new Error('unknown pane');
			}
			return host.revealPane(pane);
		}
		case 'devforge_audit_log':
			return { entries: request.audit.recent(clampInt(args.limit, 20, 1, 100)) };
		case 'devforge.measurements.summary':
			return remoteCall(request, remote => remote.measurementsSummary({
				scope: requiredScope(args),
				window: requiredWindow(args),
				...(optionalString(args, 'orgId') ? { orgId: optionalString(args, 'orgId') } : {})
			}, request.callerToken));
		case 'devforge.measurements.series':
			return remoteCall(request, remote => remote.measurementsSeries({
				scope: requiredScope(args),
				window: requiredWindow(args),
				...(optionalString(args, 'devspaceId') ? { devspaceId: optionalString(args, 'devspaceId') } : {})
			}, request.callerToken));
		case 'devforge.optimization.recommendations': {
			const summary = await remoteCall(request, remote => remote.measurementsSummary({
				scope: requiredScope(args),
				window: optionalWindow(args) ?? '24h',
				...(optionalString(args, 'orgId') ? { orgId: optionalString(args, 'orgId') } : {})
			}, request.callerToken)) as { recommendations?: unknown };
			return { recommendations: Array.isArray(summary.recommendations) ? summary.recommendations : [] };
		}
		case 'devforge.optimization.apply':
			return remoteCall(request, remote => remote.optimize(requiredString(args, 'devspaceId'), {
				action: requiredAction(args),
				...(typeof args.cpuLimit === 'number' ? { cpuLimit: args.cpuLimit } : {}),
				...(typeof args.memoryMiB === 'number' && Number.isInteger(args.memoryMiB) ? { memoryMiB: args.memoryMiB } : {})
			}, request.callerToken));
		case 'devforge.remote.list':
			return remoteCall(request, remote => remote.list());
		case 'devforge.remote.connect':
			return remoteCall(request, remote => remote.connect(requiredString(args, 'devspaceId')));
		default:
			throw new Error(`unknown tool ${request.name}`);
	}
}

async function runBoundedCommand(host: DevForgeHost, roots: readonly string[], args: Record<string, unknown>): Promise<unknown> {
	const command = requiredString(args, 'command');
	if (command.includes('/') || command.includes('\\') || !COMMAND_ALLOWLIST.has(command)) {
		throw new Error('command is not allowlisted');
	}
	const argv = Array.isArray(args.args) ? args.args.map(item => {
		if (typeof item !== 'string') {
			throw new Error('command args must be strings');
		}
		return item;
	}) : undefined;
	if (!argv) {
		throw new Error('command args must be an array');
	}
	const cwd = optionalString(args, 'cwd');
	return host.runCommand(command, argv, cwd ? resolveInsideRoots(cwd, roots) : roots[0], clampInt(args.timeoutMs, 15_000, 100, 60_000), 16_000);
}

function parseEdits(value: unknown, roots: readonly string[]): TextEdit[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EDITS) {
		throw new Error(`edits must contain 1 to ${MAX_EDITS} entries`);
	}
	return value.map(item => {
		const edit = asRecord(item);
		const newText = requiredString(edit, 'newText');
		if (newText.length > 100_000) {
			throw new Error('edit text is too large');
		}
		return {
			path: resolveInsideRoots(requiredString(edit, 'path'), roots),
			startLine: requiredInt(edit, 'startLine'),
			startCharacter: requiredInt(edit, 'startCharacter'),
			endLine: requiredInt(edit, 'endLine'),
			endCharacter: requiredInt(edit, 'endCharacter'),
			newText
		};
	});
}

function finish(request: DispatchRequest, summary: string, ok: boolean, value: unknown): ToolCallResult {
	const body = value;
	const error = !ok && body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : undefined;
	if (request.name !== 'devforge_audit_log') {
		request.audit.record({ client: request.client, tool: request.name, argsSummary: summary, ok, ...(error ? { error } : {}) });
	}
	let text = JSON.stringify(body);
	if (text.length > MAX_TEXT) {
		text = text.slice(0, MAX_TEXT) + '…';
	}
	return { content: [{ type: 'text', text }], structuredContent: body, isError: !ok };
}

async function remoteCall(request: DispatchRequest, run: (remote: RemoteBridge) => Promise<unknown>): Promise<unknown> {
	if (!request.remote) {
		throw new Error('connect to DevForge-Server in the DevForgeOS panel first');
	}
	try {
		return await run(request.remote);
	} catch (err) {
		if (err instanceof DevForgeServerError) {
			const permission = err.requiredPermission ? ` Required permission: ${err.requiredPermission}.` : '';
			throw new Error(`${err.message}${permission}`.trim());
		}
		throw err;
	}
}

function requiredScope(args: Record<string, unknown>): MeasurementScope {
	const value = requiredString(args, 'scope');
	if (value !== 'self' && value !== 'org' && value !== 'fleet') {
		throw new Error('scope must be self, org, or fleet');
	}
	return value;
}

function requiredWindow(args: Record<string, unknown>): MeasurementWindow {
	const value = requiredString(args, 'window');
	if (value !== '1h' && value !== '24h' && value !== '7d') {
		throw new Error('window must be 1h, 24h, or 7d');
	}
	return value;
}

function optionalWindow(args: Record<string, unknown>): MeasurementWindow | undefined {
	const value = optionalString(args, 'window');
	if (!value) {
		return undefined;
	}
	if (value !== '1h' && value !== '24h' && value !== '7d') {
		throw new Error('window must be 1h, 24h, or 7d');
	}
	return value;
}

function requiredAction(args: Record<string, unknown>): OptimizeAction {
	const value = requiredString(args, 'action');
	if (value !== 'stop_idle' && value !== 'rightsize') {
		throw new Error('action must be stop_idle or rightsize');
	}
	return value;
}

function summarize(value: unknown): string {
	try {
		return JSON.stringify(value ?? {}).slice(0, 240);
	} catch {
		return '';
	}
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {};
	}
	return value as Record<string, unknown>;
}

function requiredString(args: Record<string, unknown>, key: string): string {
	const value = args[key];
	if (typeof value !== 'string' || value.length === 0) {
		throw new Error(`${key} is required`);
	}
	return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
	const value = args[key];
	if (value === undefined) {
		return undefined;
	}
	if (typeof value !== 'string' || value.length === 0) {
		throw new Error(`${key} must be a string`);
	}
	return value;
}

function requiredInt(args: Record<string, unknown>, key: string): number {
	const value = args[key];
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
		throw new Error(`${key} must be a positive integer`);
	}
	return value;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	if (typeof value !== 'number' || !Number.isInteger(value)) {
		return fallback;
	}
	return Math.min(max, Math.max(min, value));
}

export function isPathEscape(err: unknown): boolean {
	return err instanceof PathEscapeError;
}
