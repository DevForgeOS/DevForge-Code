/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

export function formatStatusText(input: { mode: 'local' | 'devspace'; running: boolean; sessions: number }): string {
	const mode = input.mode === 'devspace' ? 'DevSpace' : 'Local';
	const state = input.running ? 'Running' : 'Stopped';
	return `$(server) DevForgeOS ${mode} · MCP ${state} · ${input.sessions}`;
}
