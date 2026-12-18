/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { AuditEntry } from '../audit/ringBuffer.ts';
import type { ClientKind } from '../setup/clientSetup.ts';

export interface PanelState {
	readonly launchMode: 'local' | 'devspace';
	readonly mode: 'host' | 'local' | 'devspace';
	readonly running: boolean;
	readonly sessions: number;
	readonly endpoint: string;
	readonly issuer: string;
	readonly audience: string;
	readonly scope: string;
	readonly clientId: string;
	readonly publicMcpUrl: string;
	readonly groups: {
		readonly workspace: boolean;
		readonly editor: boolean;
		readonly terminal: boolean;
		readonly git: boolean;
		readonly ui: boolean;
	};
	readonly audit: readonly AuditEntry[];
	readonly message: string;
}

export type PanelMessage =
	| { readonly type: 'setMode'; readonly mode: PanelState['mode'] }
	| { readonly type: 'setEnabled'; readonly enabled: boolean }
	| { readonly type: 'setGroup'; readonly group: keyof PanelState['groups']; readonly enabled: boolean }
	| { readonly type: 'setField'; readonly field: 'issuer' | 'audience' | 'scope' | 'clientId' | 'publicMcpUrl'; readonly value: string }
	| { readonly type: 'copy'; readonly client: ClientKind }
	| { readonly type: 'connect' }
	| { readonly type: 'disconnect' };

export function reducePanel(state: PanelState, message: PanelMessage): PanelState {
	switch (message.type) {
		case 'setMode':
			return { ...state, mode: message.mode, message: '' };
		case 'setEnabled':
			return { ...state, running: message.enabled, message: '' };
		case 'setGroup':
			return { ...state, groups: { ...state.groups, [message.group]: message.enabled }, message: '' };
		case 'setField':
			return { ...state, [message.field]: message.value, message: '' };
		default:
			return state;
	}
}

export function renderPanelHtml(state: PanelState, nonce: string): string {
	const groups = (Object.keys(state.groups) as (keyof PanelState['groups'])[]).map(group => {
		return `<label><input type="checkbox" data-group="${group}" ${state.groups[group] ? 'checked' : ''}/> ${escapeHtml(group)}</label>`;
	}).join('');
	const audit = state.audit.length === 0
		? '<p class="empty">No AI tool calls yet.</p>'
		: state.audit.map(entry => `<li class="${entry.ok ? 'ok' : 'bad'}"><code>${escapeHtml(entry.tool)}</code> ${escapeHtml(entry.argsSummary)} ${entry.error ? `<em>${escapeHtml(entry.error)}</em>` : ''}</li>`).join('');
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';"/>
<style>
	body { font: 13px/1.45 var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-sideBar-background); margin: 0; padding: 12px; }
	h2 { font-size: 13px; margin: 16px 0 8px; }
	button, select, input[type="text"] { font: inherit; color: inherit; background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px; }
	button { padding: 4px 8px; cursor: pointer; margin: 0 6px 6px 0; }
	input[type="text"], select { width: 100%; box-sizing: border-box; padding: 4px 6px; margin-bottom: 8px; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
	.status { padding: 8px; border: 1px solid var(--vscode-widget-border, transparent); border-radius: 6px; }
	.ok { color: var(--vscode-testing-iconPassed, #89d185); }
	.bad { color: var(--vscode-testing-iconFailed, #f14c4c); }
	.empty, .hint { opacity: .8; }
	ul { padding-left: 16px; }
	code { font-family: var(--vscode-editor-font-family); }
</style>
</head>
<body>
	<div class="status">
		<strong>${escapeHtml(effectiveMode(state))}</strong>
		<span> · MCP ${state.running ? 'Running' : 'Stopped'}</span>
		<span> · ${state.sessions} client${state.sessions === 1 ? '' : 's'}</span>
		<div class="hint">${escapeHtml(state.endpoint || 'MCP endpoint starts with the server')}</div>
	</div>
	<h2>Server</h2>
	<label>Auth mode</label>
	<select id="mode">
		<option value="host" ${state.mode === 'host' ? 'selected' : ''}>Follow launch (${escapeHtml(state.launchMode)})</option>
		<option value="local" ${state.mode === 'local' ? 'selected' : ''}>Local loopback</option>
		<option value="devspace" ${state.mode === 'devspace' ? 'selected' : ''}>Private DevSpace</option>
	</select>
	<div class="row">
		<button id="toggle" type="button">${state.running ? 'Stop MCP' : 'Start MCP'}</button>
	</div>
	<h2>Tool groups</h2>
	<div class="row">${groups}</div>
	<h2>Private DevSpace</h2>
	<label>Nomen issuer</label>
	<input id="issuer" type="text" value="${escapeHtml(state.issuer)}" placeholder="Issuer URL from your identity provider"/>
	<label>Audience</label>
	<input id="audience" type="text" value="${escapeHtml(state.audience)}"/>
	<label>Scope</label>
	<input id="scope" type="text" value="${escapeHtml(state.scope)}"/>
	<label>Client id</label>
	<input id="clientId" type="text" value="${escapeHtml(state.clientId)}"/>
	<label>Public MCP URL</label>
	<input id="publicMcpUrl" type="text" value="${escapeHtml(state.publicMcpUrl)}" placeholder="Public MCP URL for hosted clients"/>
	<div class="row">
		<button id="connect" type="button">Connect with Nomen</button>
		<button id="disconnect" type="button">Disconnect</button>
	</div>
	<h2>Install an AI client</h2>
	<div class="row">
		<button type="button" data-copy="grok">Copy Grok config</button>
		<button type="button" data-copy="codex">Copy Codex config</button>
		<button type="button" data-copy="claude">Copy Claude config</button>
	</div>
	<p class="hint">${escapeHtml(state.message)}</p>
	<h2>AI audit</h2>
	<ul>${audit}</ul>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const post = (message) => vscode.postMessage(message);
		document.getElementById('mode').addEventListener('change', (event) => post({ type: 'setMode', mode: event.target.value }));
		document.getElementById('toggle').addEventListener('click', () => post({ type: 'setEnabled', enabled: ${state.running ? 'false' : 'true'} }));
		document.getElementById('connect').addEventListener('click', () => post({ type: 'connect' }));
		document.getElementById('disconnect').addEventListener('click', () => post({ type: 'disconnect' }));
		for (const input of document.querySelectorAll('[data-group]')) {
			input.addEventListener('change', () => post({ type: 'setGroup', group: input.dataset.group, enabled: input.checked }));
		}
		for (const button of document.querySelectorAll('[data-copy]')) {
			button.addEventListener('click', () => post({ type: 'copy', client: button.dataset.copy }));
		}
		for (const field of ['issuer', 'audience', 'scope', 'clientId', 'publicMcpUrl']) {
			document.getElementById(field).addEventListener('change', (event) => post({ type: 'setField', field, value: event.target.value }));
		}
	</script>
</body>
</html>`;
}

export function effectiveMode(state: Pick<PanelState, 'mode' | 'launchMode'>): 'Local' | 'DevSpace' {
	const mode = state.mode === 'host' ? state.launchMode : state.mode;
	return mode === 'devspace' ? 'DevSpace' : 'Local';
}

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char);
}
