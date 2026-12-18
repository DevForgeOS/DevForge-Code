/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startFixtureServer } from '../standalone.ts';
import { LOOPBACK_HOST } from '../runtime/config.ts';
import { rsaIssuer } from './support.ts';

async function rpc(url: string, token: string, body: unknown, session?: string): Promise<{ status: number; session?: string; json: Record<string, unknown> }> {
	const response = await fetch(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			authorization: `Bearer ${token}`,
			...(session ? { 'mcp-session-id': session } : {})
		},
		body: JSON.stringify(body)
	});
	const text = await response.text();
	return { status: response.status, session: response.headers.get('mcp-session-id') || undefined, json: text ? JSON.parse(text) as Record<string, unknown> : {} };
}

test('local streamable HTTP discovers tools and calls diagnostics', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-http-'));
	fs.writeFileSync(path.join(root, 'app.ts'), 'export const answer = 42;\n');
	const server = await startFixtureServer({ mode: 'local', roots: [root], token: 'local-test-token' });
	try {
		const health = await fetch(`http://${LOOPBACK_HOST}:${server.port}/health`);
		assert.equal(health.status, 200);
		const denied = await rpc(server.url, 'nope', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
		assert.equal(denied.status, 401);
		const init = await rpc(server.url, 'local-test-token', {
			jsonrpc: '2.0', id: 1, method: 'initialize',
			params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'grok', version: '1.0.0' } }
		});
		assert.equal(init.status, 200);
		assert.ok(init.session);
		const result = init.json.result as { instructions: string };
		assert.match(result.instructions, /devforge_read_range/);
		await rpc(server.url, 'local-test-token', { jsonrpc: '2.0', method: 'notifications/initialized' }, init.session);
		const tools = await rpc(server.url, 'local-test-token', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, init.session);
		const names = ((tools.json.result as { tools: { name: string }[] }).tools).map(tool => tool.name);
		assert.ok(names.includes('devforge_diagnostics'));
		assert.ok(names.includes('devforge_execute_command'));
		const call = await rpc(server.url, 'local-test-token', {
			jsonrpc: '2.0', id: 3, method: 'tools/call',
			params: { name: 'devforge_read_range', arguments: { path: 'app.ts', startLine: 1, endLine: 1 } }
		}, init.session);
		const payload = call.json.result as { isError: boolean; structuredContent: { text: string } };
		assert.equal(payload.isError, false);
		assert.match(payload.structuredContent.text, /answer/);
		assert.equal(server.sessionCount(), 1);
	} finally {
		await server.close();
	}
});

test('devspace mode verifies Nomen JWTs and enforces the workspace claim', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-nomen-'));
	const child = path.join(root, 'app');
	fs.mkdirSync(child);
	fs.writeFileSync(path.join(child, 'lib.ts'), 'export const name = "app";\n');
	const keys = rsaIssuer();
	const issuer = 'https://auth.example.test';
	const server = await startFixtureServer({
		mode: 'devspace',
		roots: [root],
		issuer,
		audience: 'devforge',
		scope: 'devforge:mcp',
		jwks: keys.jwks,
		projectsRoot: root
	});
	const now = Math.floor(Date.now() / 1000);
	const good = keys.token({ iss: issuer, aud: 'devforge', sub: 'ada', scope: 'devforge:mcp', exp: now + 300, workspace: child });
	try {
		const missing = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
		assert.equal(missing.status, 401);
		assert.match(missing.headers.get('www-authenticate') || '', /resource_metadata/);
		const metadata = await fetch(`http://${LOOPBACK_HOST}:${server.port}/.well-known/oauth-protected-resource`);
		const doc = await metadata.json() as { authorization_servers: string[] };
		assert.deepEqual(doc.authorization_servers, [issuer]);
		const init = await rpc(server.url, good, {
			jsonrpc: '2.0', id: 1, method: 'initialize',
			params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'grok', version: '1' } }
		});
		assert.equal(init.status, 200);
		const outside = keys.token({ iss: issuer, aud: 'devforge', sub: 'ada', scope: 'devforge:mcp', exp: now + 300, workspace: path.join(path.dirname(root), 'not-this-devspace') });
		const blocked = await rpc(server.url, outside, {
			jsonrpc: '2.0', id: 1, method: 'initialize',
			params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'grok', version: '1' } }
		});
		assert.equal(blocked.status, 200);
		const call = await rpc(server.url, outside, {
			jsonrpc: '2.0', id: 2, method: 'tools/call',
			params: { name: 'devforge_workspace_roots', arguments: {} }
		}, blocked.session);
		const result = call.json.result as { isError: boolean };
		assert.equal(result.isError, true);
		const wrongAudience = keys.token({ iss: issuer, aud: 'other', sub: 'ada', scope: 'devforge:mcp', exp: now + 300 });
		const rejected = await rpc(server.url, wrongAudience, { jsonrpc: '2.0', id: 1, method: 'ping' });
		assert.equal(rejected.status, 401);
	} finally {
		await server.close();
	}
});
