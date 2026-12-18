/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFilesystemHost } from '../host/filesystemHost.ts';
import { PathEscapeError, resolveInsideRoots } from '../host/pathGuard.ts';
import { AuditLog } from '../audit/ringBuffer.ts';
import { dispatchTool } from '../tools/dispatch.ts';

test('path guard rejects traversal and accepts children', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-root-'));
	fs.writeFileSync(path.join(root, 'note.txt'), 'alpha\n');
	assert.equal(path.basename(resolveInsideRoots('note.txt', [root])), 'note.txt');
	assert.throws(() => resolveInsideRoots('../secret', [root]), PathEscapeError);
	assert.throws(() => resolveInsideRoots('/etc/passwd', [root]), PathEscapeError);
});

test('dispatch reads a range, records the audit, and blocks escapes', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-dispatch-'));
	fs.writeFileSync(path.join(root, 'main.ts'), 'export function greet() {\n  return "hi";\n}\n');
	const host = createFilesystemHost({
		roots: [root],
		diagnostics: [{ path: path.join(root, 'main.ts'), severity: 'error', message: 'unused', line: 1, character: 1 }]
	});
	const audit = new AuditLog();
	const groups = new Set(['workspace', 'editor', 'terminal', 'git', 'ui'] as const);
	const roots = await dispatchTool({ host, groups, audit, client: 'grok', name: 'devforge_workspace_roots', args: {} });
	assert.equal(roots.isError, false);
	const range = await dispatchTool({ host, groups, audit, client: 'grok', name: 'devforge_read_range', args: { path: 'main.ts', startLine: 1, endLine: 1 } });
	assert.match(range.content[0].text, /greet/);
	const escaped = await dispatchTool({ host, groups, audit, client: 'grok', name: 'devforge_read_range', args: { path: '../outside', startLine: 1, endLine: 1 } });
	assert.equal(escaped.isError, true);
	const diagnostics = await dispatchTool({ host, groups, audit, client: 'grok', name: 'devforge_diagnostics', args: {} });
	assert.match(diagnostics.content[0].text, /unused/);
	const ui = await dispatchTool({ host, groups, audit, client: 'grok', name: 'devforge_reveal_pane', args: { pane: 'explorer' } });
	assert.equal(ui.isError, false);
	assert.deepEqual(host.panes, ['explorer']);
	const denied = await dispatchTool({ host, groups, audit, client: 'grok', name: 'devforge_execute_command', args: { command: 'workbench.action.terminal.sendSequence' } });
	assert.equal(denied.isError, true);
	assert.ok(audit.recent(10).some(entry => entry.tool === 'devforge_reveal_pane' && entry.ok));
});
