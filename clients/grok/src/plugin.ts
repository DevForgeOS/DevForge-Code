/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'node:fs';
import { grokDocument, type ConnectionProfile } from '../../../extensions/devforge-mcp/src/setup/clientSetup.ts';
import { TOKEN_SAVING_INSTRUCTIONS } from '../../../extensions/devforge-mcp/src/setup/instructions.ts';

export interface DiscoveredTool {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
	readonly isError: boolean;
	readonly text: string;
	readonly structuredContent: unknown;
}

export interface GrokPluginSession {
	readonly profile: ConnectionProfile;
	readonly instructions: string;
	listTools(): Promise<readonly DiscoveredTool[]>;
	callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<ToolCall>;
	readResource(uri: string): Promise<unknown>;
	close(): Promise<void>;
}

export async function connectDevForge(profile: ConnectionProfile, fetchImpl: typeof fetch = fetch): Promise<GrokPluginSession> {
	const document = grokDocument(profile);
	let sessionId = '';
	const post = async (body: unknown) => {
		const headers: Record<string, string> = {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': '2025-11-25'
		};
		if (profile.token) {
			headers.authorization = `Bearer ${profile.token}`;
		}
		if (sessionId) {
			headers['mcp-session-id'] = sessionId;
		}
		const response = await fetchImpl(profile.mcpUrl, { method: 'POST', headers, body: JSON.stringify(body) });
		const next = response.headers.get('mcp-session-id');
		if (next) {
			sessionId = next;
		}
		if (!response.ok) {
			throw new Error(`DevForgeOS MCP ${response.status}: ${await response.text()}`);
		}
		if (response.status === 202) {
			return {};
		}
		return response.json() as Promise<{ result?: unknown; error?: { message?: string } }>;
	};
	const initialized = await post({
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: {
			protocolVersion: '2025-11-25',
			capabilities: {},
			clientInfo: { name: 'grok', version: '1.0.0' }
		}
	});
	if (initialized.error) {
		throw new Error(initialized.error.message || 'initialize failed');
	}
	await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
	return {
		profile,
		instructions: typeof document.instructions === 'string' ? document.instructions : TOKEN_SAVING_INSTRUCTIONS,
		async listTools() {
			const reply = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
			const result = reply.result as { tools?: DiscoveredTool[] } | undefined;
			return result?.tools ?? [];
		},
		async callTool(name, args) {
			const reply = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } });
			if (reply.error) {
				throw new Error(reply.error.message || 'tool call failed');
			}
			const result = reply.result as { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown };
			return {
				isError: result.isError === true,
				text: result.content?.[0]?.text || '',
				structuredContent: result.structuredContent
			};
		},
		async readResource(uri) {
			const reply = await post({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri } });
			return reply.result;
		},
		async close() {
			await fetchImpl(profile.mcpUrl, { method: 'DELETE', headers: sessionId ? { 'mcp-session-id': sessionId, authorization: profile.token ? `Bearer ${profile.token}` : '' } : {} });
		}
	};
}

export function loadManifest(manifestPath: string): { contract: string; client: string; transport: string } {
	return JSON.parse(readFileSync(manifestPath, 'utf8')) as { contract: string; client: string; transport: string };
}

export { TOKEN_SAVING_INSTRUCTIONS };
