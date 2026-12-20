/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { ToolGroup } from '../tools/catalog.ts';

/** Loopback bind required by local mode. Not a configured service address. */
export const LOOPBACK_HOST = '127.0.0.1';

export interface EffectiveConfig {
	readonly enabled: boolean;
	readonly mode: 'local' | 'devspace';
	readonly modeSetting: 'host' | 'local' | 'devspace';
	readonly launchMode: 'local' | 'devspace';
	readonly port: number;
	readonly hostBind: string;
	readonly issuer: string;
	readonly audience: string;
	readonly scope: string;
	readonly clientId: string;
	readonly publicMcpUrl: string;
	readonly groups: ReadonlySet<ToolGroup>;
}

export function readEffectiveConfig(values: {
	readonly enabled: boolean;
	readonly modeSetting: string;
	readonly port: number;
	readonly issuer: string;
	readonly audience: string;
	readonly scope: string;
	readonly clientId: string;
	readonly publicMcpUrl: string;
	readonly groups: { readonly workspace: boolean; readonly editor: boolean; readonly terminal: boolean; readonly git: boolean; readonly ui: boolean; readonly telemetry: boolean; readonly remote: boolean };
}, env: { readonly [key: string]: string | undefined }): EffectiveConfig {
	const launchMode = (env.DEVFORGE_MODE || '').trim().toLowerCase() === 'devspace' ? 'devspace' : 'local';
	const modeSetting = values.modeSetting === 'local' || values.modeSetting === 'devspace' ? values.modeSetting : 'host';
	const mode = modeSetting === 'host' ? launchMode : modeSetting;
	const groups = new Set<ToolGroup>();
	for (const group of ['workspace', 'editor', 'terminal', 'git', 'ui', 'telemetry', 'remote'] as const) {
		if (values.groups[group]) {
			groups.add(group);
		}
	}
	const issuer = values.issuer.trim() || env.NOMEN_ISSUER?.trim() || '';
	const audience = values.audience.trim() || env.NOMEN_AUDIENCE?.trim() || 'devforge';
	const scope = values.scope.trim() || env.NOMEN_SCOPE?.trim() || 'devforge:mcp';
	const clientId = values.clientId.trim() || env.NOMEN_CLIENT_ID?.trim() || 'devforge';
	const publicMcpUrl = values.publicMcpUrl.trim() || env.DEVFORGE_PUBLIC_MCP_URL?.trim() || '';
	return {
		enabled: values.enabled,
		mode,
		modeSetting,
		launchMode,
		port: Number.isInteger(values.port) && values.port > 0 ? values.port : 8095,
		hostBind: LOOPBACK_HOST,
		issuer,
		audience,
		scope,
		clientId,
		publicMcpUrl,
		groups
	};
}
