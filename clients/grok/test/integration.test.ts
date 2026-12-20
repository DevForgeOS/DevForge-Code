/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../../../extensions/devforge-mcp/src/standalone.ts';
import { rsaIssuer } from '../../../extensions/devforge-mcp/src/test/support.ts';
import { connectDevForge, loadManifest, TOKEN_SAVING_INSTRUCTIONS } from '../src/plugin.ts';

test('Grok plugin discovers DevForge tools and calls workspace, diagnostics, and UI tools', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-grok-'));
	fs.writeFileSync(path.join(root, 'widget.ts'), 'export function widget() {\n  return true;\n}\n');
	const server = await startFixtureServer({
		mode: 'local',
		roots: [root],
		token: 'grok-session',
		workspace: undefined
	});
	try {
		const manifest = loadManifest(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin.manifest.json'));
		assert.equal(manifest.contract, 'devforge.client.v1');
		assert.equal(manifest.client, 'grok');
		assert.equal(manifest.transport, 'streamable-http');
		const session = await connectDevForge({ mode: 'local', mcpUrl: server.url, token: 'grok-session' });
		assert.match(session.instructions, /devforge_read_range/);
		assert.equal(session.instructions, TOKEN_SAVING_INSTRUCTIONS);
		const tools = await session.listTools();
		const names = tools.map(tool => tool.name);
		for (const required of ['devforge_workspace_roots', 'devforge_diagnostics', 'devforge_reveal_pane', 'devforge_text_search', 'devforge.measurements.summary', 'devforge.remote.list']) {
			assert.ok(names.includes(required), required);
		}
		const roots = await session.callTool('devforge_workspace_roots', {});
		assert.equal(roots.isError, false);
		assert.match(roots.text, /devforge-grok/);
		const search = await session.callTool('devforge_text_search', { query: 'widget', glob: '*.ts' });
		assert.equal(search.isError, false);
		assert.match(search.text, /widget/);
		const diagnostics = await session.callTool('devforge_diagnostics', {});
		assert.equal(diagnostics.isError, false);
		const ui = await session.callTool('devforge_reveal_pane', { pane: 'devforge' });
		assert.equal(ui.isError, false);
		const audit = await session.callTool('devforge_audit_log', { limit: 10 });
		assert.match(audit.text, /devforge_reveal_pane/);
		await session.close();
	} finally {
		await server.close();
	}
});

test('Grok plugin uses a Nomen access token against a DevSpace MCP server', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-grok-space-'));
	fs.writeFileSync(path.join(root, 'readme.md'), 'hello\n');
	const keys = rsaIssuer();
	const issuer = 'https://nomen.example.test';
	const server = await startFixtureServer({
		mode: 'devspace',
		roots: [root],
		issuer,
		audience: 'devforge',
		scope: 'devforge:mcp',
		jwks: keys.jwks
	});
	const token = keys.token({
		iss: issuer,
		aud: 'devforge',
		sub: 'grok',
		scope: 'openid devforge:mcp',
		exp: Math.floor(Date.now() / 1000) + 300
	});
	try {
		await assert.rejects(() => connectDevForge({
			mode: 'devspace',
			mcpUrl: server.url,
			token: 'not-a-jwt',
			issuer,
			audience: 'devforge',
			scope: 'devforge:mcp',
			clientId: 'devforge'
		}));
		const session = await connectDevForge({
			mode: 'devspace',
			mcpUrl: server.url,
			token,
			issuer,
			audience: 'devforge',
			scope: 'devforge:mcp',
			clientId: 'devforge'
		});
		const call = await session.callTool('devforge_workspace_roots', {});
		assert.equal(call.isError, false);
		assert.match(call.text, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
		await session.close();
	} finally {
		await server.close();
	}
});
