/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { createInterface } from 'node:readline';

export interface StdioBridgeOptions {
	readonly url: string;
	readonly token?: string;
	readonly input: NodeJS.ReadableStream;
	readonly output: NodeJS.WritableStream;
	readonly fetchImpl?: typeof fetch;
}

/** Newline-delimited JSON-RPC on stdio, forwarded to the loopback Streamable HTTP server. */
export async function runStdioBridge(options: StdioBridgeOptions): Promise<void> {
	const fetchImpl = options.fetchImpl ?? fetch;
	let session: string | undefined;
	const lines = createInterface({ input: options.input });
	for await (const line of lines) {
		if (!line.trim()) {
			continue;
		}
		const headers: Record<string, string> = {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream'
		};
		if (options.token) {
			headers.authorization = `Bearer ${options.token}`;
		}
		if (session) {
			headers['mcp-session-id'] = session;
		}
		const response = await fetchImpl(options.url, { method: 'POST', headers, body: line });
		const next = response.headers.get('mcp-session-id');
		if (next) {
			session = next;
		}
		if (response.status === 202 || response.status === 204) {
			continue;
		}
		const text = await response.text();
		if (text) {
			options.output.write(text.trim() + '\n');
		}
	}
}

function argValue(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

const invokedDirectly = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (invokedDirectly) {
	const url = argValue('--url') || process.env.DEVFORGE_MCP_URL;
	if (!url) {
		process.stderr.write('stdio bridge requires --url or DEVFORGE_MCP_URL\n');
		process.exit(1);
	}
	runStdioBridge({
		url,
		token: argValue('--token') || process.env.DEVFORGE_MCP_TOKEN,
		input: process.stdin,
		output: process.stdout
	}).catch(err => {
		process.stderr.write(err instanceof Error ? err.message + '\n' : 'bridge failed\n');
		process.exit(1);
	});
}
