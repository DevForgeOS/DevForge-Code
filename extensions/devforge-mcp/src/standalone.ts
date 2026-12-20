/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { JwksCache, type JwksDocument } from './auth/nomenJwt.ts';
import type { AuthConfig } from './auth/guard.ts';
import { generateSessionToken } from './auth/sessionToken.ts';
import { createFilesystemHost } from './host/filesystemHost.ts';
import type { DevForgeHost } from './host/contract.ts';
import { startMcpServer, type RunningMcpServer } from './mcp/httpServer.ts';
import { LOOPBACK_HOST } from './runtime/config.ts';
import type { RemoteBridge } from './remote/remoteSession.ts';
import type { ToolGroup } from './tools/catalog.ts';

export interface FixtureServerOptions {
	readonly mode: 'local' | 'devspace';
	readonly roots: readonly string[];
	readonly token?: string;
	readonly issuer?: string;
	readonly audience?: string;
	readonly scope?: string;
	readonly jwks?: JwksDocument;
	readonly jwksUrl?: string;
	readonly workspace?: DevForgeHost;
	readonly port?: number;
	readonly projectsRoot?: string;
	readonly groups?: ReadonlySet<ToolGroup>;
	readonly remote?: RemoteBridge;
}

export async function startFixtureServer(options: FixtureServerOptions): Promise<RunningMcpServer & { token?: string }> {
	const token = options.mode === 'local' ? (options.token || generateSessionToken()) : undefined;
	const auth: AuthConfig = options.mode === 'local'
		? { mode: 'local', token: token || '' }
		: {
			mode: 'devspace',
			issuer: options.issuer || '',
			audience: options.audience || 'devforge',
			scope: options.scope || 'devforge:mcp',
			jwks: options.jwksUrl ? new JwksCache(options.jwksUrl, 60_000, fetch) : (options.jwks || { keys: [] })
		};
	const running = await startMcpServer({
		hostBind: LOOPBACK_HOST,
		port: options.port ?? 0,
		mode: options.mode,
		auth,
		workspace: options.workspace ?? createFilesystemHost({ roots: options.roots }),
		groups: options.groups ?? new Set<ToolGroup>(['workspace', 'editor', 'terminal', 'git', 'ui', 'telemetry', 'remote']),
		projectsRoot: options.projectsRoot,
		...(options.remote ? { remote: options.remote } : {})
	});
	return token ? { ...running, token } : running;
}
