/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { ConnectInfo, DevForgeServerClient } from './serverClient.ts';
import { SshConfigManager } from './sshConfigManager.ts';

export interface RemoteConnectResult {
	readonly connect: ConnectInfo;
	readonly alias: string;
	readonly usedSsh: boolean;
	readonly browserUrl: string;
	readonly mcpUrl: string;
}

export interface RemoteConnectHost {
	openRemoteWindow(alias: string): Promise<boolean>;
	openBrowser(url: string): Promise<void>;
}

export async function connectRemoteDevSpace(options: {
	readonly client: DevForgeServerClient;
	readonly devspaceId: string;
	readonly ssh?: SshConfigManager;
	readonly host: RemoteConnectHost;
}): Promise<RemoteConnectResult> {
	const connect = await options.client.connect(options.devspaceId);
	const ssh = options.ssh ?? new SshConfigManager();
	const alias = ssh.aliasFor(connect.name, connect.devspaceId);
	let usedSsh = false;
	try {
		const keys = ssh.writeKeyPair(connect.devspaceId);
		const cert = await options.client.issueSshCert(connect.devspaceId, keys.publicKey);
		ssh.storeCertificate(keys.certificatePath, cert.certificate, cert.hostCa);
		const parsed = parseSshConfigBlock(connect.sshConfigBlock);
		const proxyCommand = parsed.proxyCommand
			|| (connect.bridgeCommand.toLowerCase().startsWith('proxycommand ')
				? connect.bridgeCommand.replace(/^ProxyCommand\s+/i, '')
				: connect.bridgeCommand.includes(' proxy ')
					? connect.bridgeCommand
					: undefined);
		ssh.writeManagedHost({
			alias,
			hostName: parsed.hostName || connect.devspaceId,
			user: parsed.user || cert.principal || connect.sshUser,
			identityFile: keys.privateKeyPath,
			certificateFile: keys.certificatePath,
			...(proxyCommand ? { proxyCommand } : {}),
			extraLines: parsed.extraLines
		});
		usedSsh = await options.host.openRemoteWindow(alias);
	} catch {
		usedSsh = false;
	}
	if (!usedSsh) {
		const browserUrl = connect.browserIdeUrl || connect.publicIdeUrl;
		if (browserUrl) {
			await options.host.openBrowser(browserUrl);
		}
	}
	return {
		connect,
		alias,
		usedSsh,
		browserUrl: connect.browserIdeUrl || connect.publicIdeUrl,
		mcpUrl: connect.mcpUrl
	};
}

export function parseConnectQuery(query: string): { server?: string; devspace?: string } {
	const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
	const server = params.get('server') || undefined;
	const devspace = params.get('devspace') || undefined;
	return {
		...(server ? { server } : {}),
		...(devspace ? { devspace } : {})
	};
}

function parseSshConfigBlock(block: string): { hostName?: string; user?: string; proxyCommand?: string; extraLines: string[] } {
	const extraLines: string[] = [];
	let hostName: string | undefined;
	let user: string | undefined;
	let proxyCommand: string | undefined;
	for (const raw of block.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#') || /^Host\s+/i.test(line) || /^Match\s+/i.test(line)) {
			continue;
		}
		const [key, ...rest] = line.split(/\s+/);
		const value = rest.join(' ').replace(/^"|"$/g, '');
		if (/^HostName$/i.test(key)) {
			hostName = value;
		} else if (/^User$/i.test(key)) {
			user = value;
		} else if (/^ProxyCommand$/i.test(key)) {
			proxyCommand = rest.join(' ');
		} else if (/^(IdentityFile|CertificateFile|IdentitiesOnly)$/i.test(key)) {
			continue;
		} else if (key) {
			extraLines.push(line);
		}
	}
	return {
		...(hostName ? { hostName } : {}),
		...(user ? { user } : {}),
		...(proxyCommand ? { proxyCommand } : {}),
		extraLines
	};
}
