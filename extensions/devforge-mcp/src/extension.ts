/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { JwksCache, resolveJwksUrl } from './auth/nomenJwt.ts';
import type { AuthConfig } from './auth/guard.ts';
import { authorizeWithLoopback } from './auth/loopbackOAuth.ts';
import { generateSessionToken } from './auth/sessionToken.ts';
import { createVscodeHost } from './host/vscodeHost.ts';
import { startMcpServer, type RunningMcpServer } from './mcp/httpServer.ts';
import { WorkbenchRemote } from './remote/workbenchRemote.ts';
import { readEffectiveConfig, type EffectiveConfig } from './runtime/config.ts';
import { renderClientSetup, type ClientKind, type ConnectionProfile } from './setup/clientSetup.ts';
import { DevForgeMcpPanel } from './ui/panel.ts';
import { effectiveMode, type PanelMessage, type PanelState } from './ui/panelModel.ts';
import { formatStatusText } from './ui/statusText.ts';

const SESSION_SECRET = 'devforge.mcp.sessionToken';
const ACCESS_SECRET = 'devforge.nomen.accessToken';

let running: RunningMcpServer | undefined;
let sessionToken = '';
let statusItem: vscode.StatusBarItem | undefined;
let remote: WorkbenchRemote | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	sessionToken = process.env.DEVFORGE_MCP_TOKEN || await context.secrets.get(SESSION_SECRET) || generateSessionToken();
	if (!process.env.DEVFORGE_MCP_TOKEN) {
		await context.secrets.store(SESSION_SECRET, sessionToken);
	}
	statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
	statusItem.command = 'devforge.mcp.focus';
	statusItem.show();
	const panel = new DevForgeMcpPanel(() => panelState(), message => onPanelMessage(context, message));
	remote = new WorkbenchRemote(context, () => panel.refresh());
	await remote.restore();
	context.subscriptions.push(
		statusItem,
		vscode.window.registerWebviewViewProvider(DevForgeMcpPanel.viewId, panel, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.window.registerUriHandler({
			handleUri: uri => remote?.handleUri(uri) ?? Promise.resolve()
		}),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('devforge.mcp') || event.affectsConfiguration('devforge.nomen')) {
				void restart().then(() => panel.refresh());
			}
		}),
		vscode.commands.registerCommand('devforge.mcp.focus', () => vscode.commands.executeCommand(`${DevForgeMcpPanel.viewId}.focus`)),
		vscode.commands.registerCommand('devforge.mcp.toggle', async () => {
			const config = vscode.workspace.getConfiguration('devforge.mcp');
			await config.update('enabled', config.get<boolean>('enabled') === false, vscode.ConfigurationTarget.Global);
		}),
		vscode.commands.registerCommand('devforge.mcp.connectDevSpace', () => connectDevSpace(context)),
		vscode.commands.registerCommand('devforge.mcp.disconnectDevSpace', () => context.secrets.delete(ACCESS_SECRET)),
		vscode.commands.registerCommand('devforge.mcp.copyClientConfig', (client: ClientKind = 'grok') => copyClient(context, client)),
		vscode.commands.registerCommand('devforge.mcp.connectServer', () => remote?.connectServer()),
		vscode.commands.registerCommand('devforge.mcp.connectRemote', (devspaceId?: string) => devspaceId ? remote?.connectDevSpace(devspaceId) : undefined)
	);
	await restart();
	panel.refresh();
	let stamp = '';
	const pulse = setInterval(() => {
		refreshStatus(currentConfig());
		const next = `${running?.sessionCount() ?? 0}:${running?.audit.recent(1)[0]?.id ?? 0}`;
		if (next !== stamp) {
			stamp = next;
			panel.refresh();
		}
	}, 2000);
	context.subscriptions.push({ dispose: () => clearInterval(pulse) });
}

export async function deactivate(): Promise<void> {
	await running?.close();
	running = undefined;
}

async function restart(): Promise<void> {
	await running?.close();
	running = undefined;
	const config = currentConfig();
	refreshStatus(config);
	if (!config.enabled) {
		return;
	}
	if (config.mode === 'devspace' && !config.issuer) {
		void vscode.window.showWarningMessage('DevForgeOS DevSpace mode needs a Nomen issuer. Set it in the DevForgeOS panel.');
		return;
	}
	try {
		running = await startMcpServer({
			hostBind: config.hostBind,
			port: config.port,
			mode: config.mode,
			auth: await authFor(config),
			workspace: createVscodeHost(),
			groups: () => currentConfig().groups,
			publicBaseUrl: config.publicMcpUrl ? config.publicMcpUrl.replace(/\/mcp$/, '') : undefined,
			projectsRoot: process.env.DEVFORGE_PROJECTS_ROOT,
			...(remote ? { remote: remote.bridge() } : {})
		});
	} catch (err) {
		void vscode.window.showErrorMessage(`DevForgeOS MCP failed to listen: ${err instanceof Error ? err.message : 'unknown error'}`);
	}
	refreshStatus(currentConfig());
}

function currentConfig(): EffectiveConfig {
	const mcp = vscode.workspace.getConfiguration('devforge.mcp');
	const nomen = vscode.workspace.getConfiguration('devforge.nomen');
	return readEffectiveConfig({
		enabled: mcp.get<boolean>('enabled') !== false,
		modeSetting: mcp.get<string>('mode') || 'host',
		port: mcp.get<number>('port') || 8095,
		issuer: nomen.get<string>('issuer') || '',
		audience: nomen.get<string>('audience') || 'devforge',
		scope: nomen.get<string>('scope') || 'devforge:mcp',
		clientId: nomen.get<string>('clientId') || 'devforge',
		publicMcpUrl: nomen.get<string>('publicMcpUrl') || '',
		groups: {
			workspace: mcp.get<boolean>('groups.workspace') !== false,
			editor: mcp.get<boolean>('groups.editor') !== false,
			terminal: mcp.get<boolean>('groups.terminal') !== false,
			git: mcp.get<boolean>('groups.git') !== false,
			ui: mcp.get<boolean>('groups.ui') !== false,
			telemetry: mcp.get<boolean>('groups.telemetry') !== false,
			remote: mcp.get<boolean>('groups.remote') !== false
		}
	}, process.env);
}

async function authFor(config: EffectiveConfig): Promise<AuthConfig> {
	if (config.mode === 'local') {
		return { mode: 'local', token: sessionToken };
	}
	const jwksUrl = await resolveJwksUrl(config.issuer, fetch);
	return { mode: 'devspace', issuer: config.issuer, audience: config.audience, scope: config.scope, jwks: new JwksCache(jwksUrl, 10 * 60_000, fetch) };
}

function refreshStatus(config: EffectiveConfig): void {
	if (!statusItem) {
		return;
	}
	statusItem.text = formatStatusText({ mode: config.mode, running: Boolean(running), sessions: running?.sessionCount() ?? 0 });
	statusItem.tooltip = running ? running.url : 'DevForgeOS MCP is stopped';
}

function panelState(): PanelState {
	const config = currentConfig();
	const remoteState = remote?.snapshot();
	return {
		launchMode: config.launchMode,
		mode: config.modeSetting,
		running: Boolean(running),
		sessions: running?.sessionCount() ?? 0,
		endpoint: running?.url || '',
		issuer: config.issuer,
		audience: config.audience,
		scope: config.scope,
		clientId: config.clientId,
		publicMcpUrl: config.publicMcpUrl,
		groups: {
			workspace: config.groups.has('workspace'),
			editor: config.groups.has('editor'),
			terminal: config.groups.has('terminal'),
			git: config.groups.has('git'),
			ui: config.groups.has('ui'),
			telemetry: config.groups.has('telemetry'),
			remote: config.groups.has('remote')
		},
		audit: running?.audit.recent(20) ?? [],
		message: '',
		serverUrl: remoteState?.serverUrl || '',
		recentServers: remoteState?.recentServers ?? [],
		signedIn: remoteState?.signedIn === true,
		displayName: remoteState?.displayName || '',
		email: remoteState?.email || '',
		role: remoteState?.role || '',
		orgName: remoteState?.orgName || '',
		brandName: remoteState?.brandName || 'DevForgeOS',
		devspaces: remoteState?.devspaces ?? [],
		remoteMessage: remoteState?.remoteMessage || ''
	};
}

async function onPanelMessage(context: vscode.ExtensionContext, message: PanelMessage | { type: string; mode?: string; enabled?: boolean; group?: string; value?: string; field?: string; client?: ClientKind; devspaceId?: string }): Promise<void> {
	const mcp = vscode.workspace.getConfiguration('devforge.mcp');
	const nomen = vscode.workspace.getConfiguration('devforge.nomen');
	if (message.type === 'setMode' && message.mode) {
		await mcp.update('mode', message.mode, vscode.ConfigurationTarget.Global);
	} else if (message.type === 'setEnabled') {
		await mcp.update('enabled', message.enabled === true, vscode.ConfigurationTarget.Global);
	} else if (message.type === 'setGroup' && message.group) {
		await mcp.update(`groups.${message.group}`, message.enabled === true, vscode.ConfigurationTarget.Global);
	} else if (message.type === 'setField' && message.field) {
		const target = message.field === 'publicMcpUrl' || message.field === 'issuer' || message.field === 'audience' || message.field === 'scope' || message.field === 'clientId'
			? nomen : mcp;
		await target.update(message.field, message.value ?? '', vscode.ConfigurationTarget.Global);
	} else if (message.type === 'copy' && message.client) {
		await copyClient(context, message.client);
	} else if (message.type === 'connect') {
		await connectDevSpace(context);
	} else if (message.type === 'disconnect') {
		await context.secrets.delete(ACCESS_SECRET);
		void vscode.window.showInformationMessage('DevForgeOS forgot the Nomen access token.');
	} else if (message.type === 'setServerUrl' && message.value !== undefined) {
		await remote?.setServerUrl(message.value);
	} else if (message.type === 'connectServer') {
		await remote?.connectServer();
	} else if (message.type === 'disconnectServer') {
		await remote?.disconnectServer();
	} else if (message.type === 'connectRemote' && message.devspaceId) {
		await remote?.connectDevSpace(message.devspaceId);
	} else if (message.type === 'openBrowser' && message.devspaceId) {
		await remote?.openBrowser(message.devspaceId);
	} else if (message.type === 'copyRemote' && message.devspaceId) {
		await remote?.copyRemoteClient(message.devspaceId, message.client ?? 'grok');
	}
	refreshStatus(currentConfig());
}

async function connectDevSpace(context: vscode.ExtensionContext): Promise<void> {
	const config = currentConfig();
	if (!config.issuer) {
		void vscode.window.showErrorMessage('Set the Nomen issuer in the DevForgeOS panel first.');
		return;
	}
	try {
		const result = await authorizeWithLoopback({
			issuer: config.issuer,
			clientId: config.clientId,
			scope: config.scope,
			audience: config.audience,
			openUrl: url => vscode.env.openExternal(vscode.Uri.parse(url))
		});
		await context.secrets.store(ACCESS_SECRET, result.accessToken);
		void vscode.window.showInformationMessage('DevForgeOS connected to Nomen. Copy a client config to install it.');
	} catch (err) {
		void vscode.window.showErrorMessage(`Nomen connect failed: ${err instanceof Error ? err.message : 'unknown error'}`);
	}
}

async function copyClient(context: vscode.ExtensionContext, client: ClientKind): Promise<void> {
	const config = currentConfig();
	const profile = await profileFor(context, config);
	const rendered = renderClientSetup(client, profile);
	await vscode.env.clipboard.writeText(rendered.body);
	void vscode.window.showInformationMessage(`Copied ${rendered.filename} for ${effectiveMode({ mode: config.modeSetting, launchMode: config.launchMode })}.`);
}

async function profileFor(context: vscode.ExtensionContext, config: EffectiveConfig): Promise<ConnectionProfile> {
	const access = await context.secrets.get(ACCESS_SECRET);
	const mcpUrl = config.mode === 'devspace'
		? (config.publicMcpUrl || running?.url || '')
		: (running?.url || `http://${config.hostBind}:${config.port}/mcp`);
	return {
		mode: config.mode,
		mcpUrl,
		...(config.mode === 'local' ? { token: sessionToken } : access ? { token: access } : {}),
		...(config.mode === 'devspace' ? { issuer: config.issuer, audience: config.audience, scope: config.scope, clientId: config.clientId } : {})
	};
}
