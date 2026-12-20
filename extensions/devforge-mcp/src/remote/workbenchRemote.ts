/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { renderClientSetup, type ClientKind } from '../setup/clientSetup.ts';
import { connectRemoteDevSpace, parseConnectQuery } from './connectRemote.ts';
import { createRemoteBridge, type RemoteBridge } from './remoteSession.ts';
import { DevForgeServerClient, type RemoteDevSpace, type ServerIdentity } from './serverClient.ts';
import { SshConfigManager } from './sshConfigManager.ts';
import type { TokenVault } from './tokenVault.ts';

const SERVER_URL_KEY = 'devforge.server.url';
const RECENT_URLS_KEY = 'devforge.server.recentUrls';

export interface RemotePanelSnapshot {
	readonly serverUrl: string;
	readonly recentServers: readonly string[];
	readonly signedIn: boolean;
	readonly displayName: string;
	readonly email: string;
	readonly role: string;
	readonly orgName: string;
	readonly brandName: string;
	readonly devspaces: readonly RemoteDevSpace[];
	readonly remoteMessage: string;
}

export class WorkbenchRemote {
	private identity: ServerIdentity | undefined;
	private devspaces: RemoteDevSpace[] = [];
	private brandName = 'DevForgeOS';
	private remoteMessage = '';
	private readonly context: vscode.ExtensionContext;
	private readonly vault: TokenVault;
	private readonly onChange: () => void;

	constructor(context: vscode.ExtensionContext, onChange: () => void) {
		this.context = context;
		this.onChange = onChange;
		this.vault = {
			get: key => Promise.resolve(context.secrets.get(key)),
			store: (key, value) => Promise.resolve(context.secrets.store(key, value)),
			delete: key => Promise.resolve(context.secrets.delete(key))
		};
	}

	bridge(): RemoteBridge {
		return createRemoteBridge({
			vault: this.vault,
			serverUrl: () => this.serverUrl(),
			connectDevSpace: id => this.connectDevSpace(id)
		});
	}

	serverUrl(): string {
		return this.context.globalState.get<string>(SERVER_URL_KEY) || '';
	}

	snapshot(): RemotePanelSnapshot {
		const org = this.identity?.orgs[0];
		return {
			serverUrl: this.serverUrl(),
			recentServers: this.context.globalState.get<string[]>(RECENT_URLS_KEY) ?? [],
			signedIn: Boolean(this.identity),
			displayName: this.identity?.displayName || '',
			email: this.identity?.email || '',
			role: this.identity?.role || '',
			orgName: org?.name || org?.slug || '',
			brandName: this.brandName,
			devspaces: this.devspaces,
			remoteMessage: this.remoteMessage
		};
	}

	async restore(): Promise<void> {
		if (!this.serverUrl()) {
			return;
		}
		try {
			await this.refreshIdentity();
		} catch {
			this.identity = undefined;
			this.devspaces = [];
		}
	}

	async setServerUrl(url: string): Promise<void> {
		const trimmed = url.trim();
		await this.context.globalState.update(SERVER_URL_KEY, trimmed);
		if (trimmed) {
			const recent = [trimmed, ...(this.context.globalState.get<string[]>(RECENT_URLS_KEY) ?? []).filter(item => item !== trimmed)].slice(0, 8);
			await this.context.globalState.update(RECENT_URLS_KEY, recent);
		}
		this.onChange();
	}

	async connectServer(): Promise<void> {
		const serverUrl = this.serverUrl();
		if (!serverUrl) {
			void vscode.window.showErrorMessage('Enter a DevForge-Server URL in the DevForgeOS panel first.');
			return;
		}
		try {
			const client = this.client();
			const discovery = await client.discover();
			this.brandName = discovery.health.brandName || 'DevForgeOS';
			await client.signIn({
				openUrl: url => vscode.env.openExternal(vscode.Uri.parse(url))
			});
			await this.refreshIdentity();
			this.remoteMessage = `Signed in to ${this.brandName}.`;
			void vscode.window.showInformationMessage(`DevForgeOS connected to ${this.brandName}.`);
		} catch (err) {
			this.remoteMessage = err instanceof Error ? err.message : 'DevForge-Server sign-in failed';
			void vscode.window.showErrorMessage(`DevForgeOS sign-in failed: ${this.remoteMessage}`);
		}
		this.onChange();
	}

	async disconnectServer(): Promise<void> {
		if (this.serverUrl()) {
			await this.client().signOut();
		}
		this.identity = undefined;
		this.devspaces = [];
		this.remoteMessage = 'Signed out of DevForge-Server.';
		this.onChange();
	}

	async connectDevSpace(devspaceId: string): Promise<unknown> {
		await this.ensureSignedIn();
		const result = await connectRemoteDevSpace({
			client: this.client(),
			devspaceId,
			ssh: new SshConfigManager(),
			host: {
				openRemoteWindow: alias => openRemoteWindow(alias),
				openBrowser: async url => {
					await vscode.env.openExternal(vscode.Uri.parse(url));
				}
			}
		});
		this.remoteMessage = result.usedSsh
			? `Opened remote DevSpace ${result.connect.name}.`
			: `Opened ${result.connect.name} in the browser IDE.`;
		this.onChange();
		return result;
	}

	async openBrowser(devspaceId: string): Promise<void> {
		await this.ensureSignedIn();
		const connect = await this.client().connect(devspaceId);
		const url = connect.browserIdeUrl || connect.publicIdeUrl;
		if (!url) {
			throw new Error('DevForge-Server did not return a browser IDE URL');
		}
		await vscode.env.openExternal(vscode.Uri.parse(url));
	}

	async copyRemoteClient(devspaceId: string, client: ClientKind): Promise<void> {
		await this.ensureSignedIn();
		const server = this.client();
		const token = await server.refreshIfNeeded();
		const connect = await server.connect(devspaceId);
		const rendered = renderClientSetup(client, {
			mode: 'devspace',
			mcpUrl: connect.mcpUrl,
			token
		});
		await vscode.env.clipboard.writeText(rendered.body);
		void vscode.window.showInformationMessage(`Copied ${rendered.filename} for ${connect.name}.`);
	}

	async handleUri(uri: vscode.Uri): Promise<void> {
		if (uri.path !== '/connect' && uri.path !== 'connect') {
			return;
		}
		const query = parseConnectQuery(uri.query);
		if (query.server) {
			await this.setServerUrl(query.server);
		}
		if (!this.identity) {
			await this.connectServer();
		}
		if (query.devspace) {
			await this.connectDevSpace(query.devspace);
		}
	}

	private client(): DevForgeServerClient {
		return new DevForgeServerClient({
			serverUrl: this.serverUrl(),
			vault: this.vault,
			openUrl: url => vscode.env.openExternal(vscode.Uri.parse(url))
		});
	}

	private async ensureSignedIn(): Promise<void> {
		if (!this.serverUrl()) {
			throw new Error('Enter a DevForge-Server URL in the DevForgeOS panel first.');
		}
		const tokens = await this.client().currentTokens();
		if (!tokens) {
			await this.connectServer();
		}
		await this.client().refreshIfNeeded();
	}

	private async refreshIdentity(): Promise<void> {
		const client = this.client();
		this.identity = await client.me();
		this.devspaces = [...await client.listDevSpaces()];
	}
}

async function openRemoteWindow(alias: string): Promise<boolean> {
	try {
		const folder = vscode.Uri.parse(`vscode-remote://ssh-remote+${alias}/`);
		await vscode.commands.executeCommand('vscode.openFolder', folder, { forceNewWindow: true });
		return true;
	} catch {
		return false;
	}
}
