/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { DevForgeServerClient, DevForgeServerError, type MeasurementScope, type MeasurementWindow, type OptimizeAction } from './serverClient.ts';
import type { TokenVault } from './tokenVault.ts';

export interface RemoteBridge {
	serverUrl(): string;
	accessToken(callerToken?: string): Promise<string>;
	client(callerToken?: string): Promise<DevForgeServerClient>;
	list(): Promise<unknown>;
	connect(devspaceId: string): Promise<unknown>;
	measurementsSummary(input: { scope: MeasurementScope; window: MeasurementWindow; orgId?: string }, callerToken?: string): Promise<unknown>;
	measurementsSeries(input: { scope: MeasurementScope; window: MeasurementWindow; devspaceId?: string }, callerToken?: string): Promise<unknown>;
	optimize(devspaceId: string, input: { action: OptimizeAction; cpuLimit?: number; memoryMiB?: number }, callerToken?: string): Promise<unknown>;
}

export interface RemoteSessionOptions {
	readonly vault: TokenVault;
	readonly serverUrl: () => string;
	readonly fetchImpl?: typeof fetch;
	readonly connectDevSpace?: (devspaceId: string) => Promise<unknown>;
}

export function createRemoteBridge(options: RemoteSessionOptions): RemoteBridge {
	const makeClient = (serverUrl: string) => new DevForgeServerClient({
		serverUrl,
		vault: options.vault,
		...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
	});

	const resolveClient = async (callerToken?: string): Promise<DevForgeServerClient> => {
		const serverUrl = options.serverUrl().trim();
		if (!serverUrl) {
			throw new DevForgeServerError('set the DevForge-Server URL in the DevForgeOS panel', 400);
		}
		const client = makeClient(serverUrl);
		if (callerToken && looksLikeServerToken(callerToken)) {
			return new TokenOverrideClient(client, callerToken);
		}
		await client.refreshIfNeeded();
		return client;
	};

	return {
		serverUrl: () => options.serverUrl(),
		async accessToken(callerToken) {
			if (callerToken && looksLikeServerToken(callerToken)) {
				return callerToken;
			}
			const client = await resolveClient();
			return client.refreshIfNeeded();
		},
		client: resolveClient,
		async list() {
			const client = await resolveClient();
			return { devspaces: await client.listDevSpaces() };
		},
		async connect(devspaceId) {
			if (options.connectDevSpace) {
				return options.connectDevSpace(devspaceId);
			}
			const client = await resolveClient();
			return client.connect(devspaceId);
		},
		async measurementsSummary(input, callerToken) {
			const client = await resolveClient(callerToken);
			return client.measurementsSummary(input);
		},
		async measurementsSeries(input, callerToken) {
			const client = await resolveClient(callerToken);
			return client.measurementsSeries(input);
		},
		async optimize(devspaceId, input, callerToken) {
			const client = await resolveClient(callerToken);
			return client.optimize(devspaceId, input);
		}
	};
}

function looksLikeServerToken(token: string): boolean {
	return token.split('.').length === 3 || token.startsWith('dfs_');
}

class TokenOverrideClient extends DevForgeServerClient {
	private readonly overrideToken: string;

	constructor(base: DevForgeServerClient, token: string) {
		super({ serverUrl: base.serverUrl, vault: new StaticVault(token) });
		this.overrideToken = token;
	}

	override async refreshIfNeeded(): Promise<string> {
		return this.overrideToken;
	}
}

class StaticVault implements TokenVault {
	private readonly token: string;

	constructor(token: string) {
		this.token = token;
	}

	async get(): Promise<string | undefined> {
		return JSON.stringify({ serverUrl: '', accessToken: this.token, tokenType: 'Bearer' });
	}

	async store(): Promise<void> {
		return undefined;
	}

	async delete(): Promise<void> {
		return undefined;
	}
}
