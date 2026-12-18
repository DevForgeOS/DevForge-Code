/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CommandResult, DevForgeHost, DiagnosticHit, EditorTab, GitStatus, SymbolHit, TaskInfo, TextEdit, TextSearchHit } from './contract.ts';
import { resolveInsideRoots } from './pathGuard.ts';

const SYMBOL_RE = /^(?:export\s+)?(?:async\s+)?(?:declare\s+)?(class|function|interface|type|const|let|enum|struct|fn)\s+([A-Za-z_][\w]*)/;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'out', 'dist']);

export interface FilesystemHostOptions {
	readonly roots: readonly string[];
	readonly diagnostics?: readonly DiagnosticHit[];
	readonly tasks?: readonly TaskInfo[];
}

export function createFilesystemHost(options: FilesystemHostOptions): DevForgeHost & {
	readonly uiActions: { command: string; args: readonly unknown[] }[];
	readonly opened: { path: string; line?: number }[];
	readonly panes: string[];
	readonly startedTasks: string[];
} {
	const roots = options.roots.map(root => path.resolve(root));
	const diagnostics = [...(options.diagnostics ?? [])];
	const tasks = [...(options.tasks ?? [{ label: 'build', source: 'devforge', group: 'build' }])];
	const editors: EditorTab[] = [];
	const uiActions: { command: string; args: readonly unknown[] }[] = [];
	const opened: { path: string; line?: number }[] = [];
	const panes: string[] = [];
	const startedTasks: string[] = [];

	const host: DevForgeHost = {
		async roots() {
			return roots;
		},
		async textSearch(query, glob, maxResults) {
			const hits: TextSearchHit[] = [];
			for (const root of roots) {
				walk(root, file => {
					if (hits.length >= maxResults || !matchGlob(file, glob)) {
						return;
					}
					const text = fs.readFileSync(file, 'utf8');
					const lines = text.split(/\r?\n/);
					for (let index = 0; index < lines.length && hits.length < maxResults; index++) {
						if (lines[index].includes(query)) {
							hits.push({ path: file, line: index + 1, text: lines[index].slice(0, 240) });
						}
					}
				});
			}
			return hits;
		},
		async documentSymbols(filePath) {
			return symbolsIn(fs.readFileSync(resolveInsideRoots(filePath, roots), 'utf8'), filePath);
		},
		async workspaceSymbols(query) {
			const hits: SymbolHit[] = [];
			const needle = query.toLowerCase();
			for (const root of roots) {
				walk(root, file => {
					if (hits.length >= 100) {
						return;
					}
					for (const symbol of symbolsIn(fs.readFileSync(file, 'utf8'), file)) {
						if (symbol.name.toLowerCase().includes(needle)) {
							hits.push(symbol);
						}
					}
				});
			}
			return hits.slice(0, 100);
		},
		async definition(filePath, line, character) {
			const word = wordAt(filePath, roots, line, character);
			const all = await host.workspaceSymbols(word);
			return all.filter(symbol => symbol.name === word).slice(0, 20);
		},
		async references(filePath, line, character) {
			const word = wordAt(filePath, roots, line, character);
			const hits: SymbolHit[] = [];
			for (const root of roots) {
				walk(root, file => {
					const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
					for (let index = 0; index < lines.length; index++) {
						if (new RegExp(`\\b${escapeRegExp(word)}\\b`).test(lines[index])) {
							hits.push({ name: word, kind: 'reference', path: file, line: index + 1, character: lines[index].indexOf(word) + 1 });
						}
					}
				});
			}
			return hits.slice(0, 100);
		},
		async hover(filePath, line) {
			const lines = fs.readFileSync(resolveInsideRoots(filePath, roots), 'utf8').split(/\r?\n/);
			return lines[line - 1] ?? '';
		},
		async openEditors() {
			return editors;
		},
		async readRange(filePath, startLine, endLine) {
			const resolved = resolveInsideRoots(filePath, roots);
			const lines = fs.readFileSync(resolved, 'utf8').split(/\r?\n/);
			const slice = lines.slice(startLine - 1, endLine);
			return { path: resolved, startLine, endLine: startLine + slice.length - 1, text: slice.join('\n') };
		},
		async diagnostics(filePath) {
			if (!filePath) {
				return diagnostics;
			}
			const resolved = resolveInsideRoots(filePath, roots);
			return diagnostics.filter(item => item.path === resolved || item.path === filePath);
		},
		async applyEdit(edits) {
			const byFile = new Map<string, TextEdit[]>();
			for (const edit of edits) {
				const resolved = resolveInsideRoots(edit.path, roots);
				const list = byFile.get(resolved) ?? [];
				list.push({ ...edit, path: resolved });
				byFile.set(resolved, list);
			}
			for (const [file, fileEdits] of byFile) {
				let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
				const ordered = [...fileEdits].sort((a, b) => b.startLine - a.startLine || b.startCharacter - a.startCharacter);
				for (const edit of ordered) {
					text = spliceEdit(text, edit);
				}
				fs.writeFileSync(file, text);
			}
			return { applied: edits.length };
		},
		async formatDocument(filePath) {
			const resolved = resolveInsideRoots(filePath, roots);
			const original = fs.readFileSync(resolved, 'utf8');
			const formatted = original.split(/\r?\n/).map(line => line.replace(/[ \t]+$/g, '')).join('\n');
			fs.writeFileSync(resolved, formatted);
			return { changed: formatted !== original.replace(/\r\n/g, '\n') };
		},
		async listTasks() {
			return tasks;
		},
		async runTask(label) {
			if (!tasks.some(task => task.label === label)) {
				throw new Error(`unknown task ${label}`);
			}
			startedTasks.push(label);
			return { started: true };
		},
		runCommand(command, args, cwd, timeoutMs, maxBytes) {
			const workdir = resolveInsideRoots(cwd ?? roots[0], roots);
			return spawnBounded(command, args, workdir, timeoutMs, maxBytes);
		},
		async gitStatus() {
			return readGitStatus(roots[0]);
		},
		async gitDiff(filePath, staged) {
			const argv = ['diff', '--no-ext-diff', '--', ...(filePath ? [resolveInsideRoots(filePath, roots)] : [])];
			if (staged) {
				argv.splice(1, 0, '--cached');
			}
			const result = await spawnBounded('git', argv, roots[0], 10_000, 16_000);
			return { diff: result.output, truncated: result.truncated };
		},
		async gitBranch() {
			const status = await readGitStatus(roots[0]);
			return { branch: status.branch };
		},
		async executeCommand(command, args) {
			uiActions.push({ command, args });
			return { executed: true };
		},
		async openFile(filePath, line) {
			const resolved = resolveInsideRoots(filePath, roots);
			opened.push(line === undefined ? { path: resolved } : { path: resolved, line });
			const existing = editors.find(editor => editor.path === resolved);
			for (const editor of editors) {
				(editor as { active: boolean }).active = false;
			}
			if (existing) {
				(existing as { active: boolean }).active = true;
			} else {
				editors.push({ path: resolved, languageId: path.extname(resolved).slice(1) || 'plaintext', dirty: false, active: true });
			}
			return line === undefined ? { opened: true, path: resolved } : { opened: true, path: resolved, line };
		},
		async revealPane(pane) {
			panes.push(pane);
			return { revealed: true, pane };
		}
	};

	return Object.assign(host, { uiActions, opened, panes, startedTasks });
}

function walk(root: string, visit: (file: string) => void): void {
	const stack = [root];
	while (stack.length > 0) {
		const current = stack.pop()!;
		let entries: fs.Dirent[] = [];
		try {
			entries = fs.readdirSync(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (SKIP_DIRS.has(entry.name)) {
				continue;
			}
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				stack.push(full);
			} else if (entry.isFile() && fs.statSync(full).size <= 1_000_000) {
				visit(full);
			}
		}
	}
}

function matchGlob(file: string, glob: string | undefined): boolean {
	if (!glob) {
		return true;
	}
	if (glob.startsWith('*.')) {
		return file.endsWith(glob.slice(1));
	}
	return file.endsWith(glob) || path.basename(file) === glob;
}

function symbolsIn(text: string, filePath: string): SymbolHit[] {
	const hits: SymbolHit[] = [];
	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const match = SYMBOL_RE.exec(lines[index].trim());
		if (match) {
			hits.push({ name: match[2], kind: match[1], path: filePath, line: index + 1, character: lines[index].indexOf(match[2]) + 1 });
		}
	}
	return hits;
}

function wordAt(filePath: string, roots: readonly string[], line: number, character: number): string {
	const lines = fs.readFileSync(resolveInsideRoots(filePath, roots), 'utf8').split(/\r?\n/);
	const text = lines[line - 1] ?? '';
	const index = Math.max(0, character - 1);
	const match = /[A-Za-z_][\w]*/g;
	let found = '';
	for (const item of text.matchAll(match)) {
		const start = item.index ?? 0;
		if (index >= start && index <= start + item[0].length) {
			found = item[0];
		}
	}
	if (!found) {
		throw new Error('no symbol at that position');
	}
	return found;
}

function spliceEdit(text: string, edit: TextEdit): string {
	const lines = text.split('\n');
	const start = offsetOf(lines, edit.startLine, edit.startCharacter);
	const end = offsetOf(lines, edit.endLine, edit.endCharacter);
	if (start > end || start > text.length) {
		throw new Error('edit range is outside the file');
	}
	return text.slice(0, start) + edit.newText + text.slice(end);
}

function offsetOf(lines: readonly string[], line: number, character: number): number {
	let pos = 0;
	const last = Math.min(line - 1, lines.length);
	for (let index = 0; index < last; index++) {
		pos += lines[index].length + 1;
	}
	return pos + Math.max(0, character - 1);
}

function spawnBounded(command: string, args: readonly string[], cwd: string, timeoutMs: number, maxBytes: number): Promise<CommandResult> {
	return new Promise(resolve => {
		let output = '';
		let truncated = false;
		const child = spawn(command, [...args], { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
		const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
		const push = (chunk: Buffer) => {
			if (output.length >= maxBytes) {
				truncated = true;
				return;
			}
			output += chunk.toString('utf8');
			if (output.length > maxBytes) {
				output = output.slice(0, maxBytes);
				truncated = true;
			}
		};
		child.stdout?.on('data', push);
		child.stderr?.on('data', push);
		child.on('error', err => {
			clearTimeout(timer);
			resolve({ exitCode: 127, output: err.message, truncated: false });
		});
		child.on('close', code => {
			clearTimeout(timer);
			resolve({ exitCode: code ?? 1, output, truncated });
		});
	});
}

async function readGitStatus(root: string): Promise<GitStatus> {
	const branch = await spawnBounded('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root, 5_000, 200);
	if (branch.exitCode !== 0) {
		return { branch: '', ahead: 0, behind: 0, files: [], detail: branch.output.trim() || 'git unavailable' };
	}
	const status = await spawnBounded('git', ['status', '--porcelain', '-b'], root, 5_000, 16_000);
	const lines = status.output.split(/\r?\n/).filter(Boolean);
	let ahead = 0;
	let behind = 0;
	const files: { path: string; status: string }[] = [];
	for (const line of lines) {
		if (line.startsWith('##')) {
			const match = /\[ahead (\d+)(?:, behind (\d+))?\]|\[behind (\d+)\]/.exec(line);
			ahead = Number(match?.[1] || 0);
			behind = Number(match?.[2] || match?.[3] || 0);
			continue;
		}
		files.push({ status: line.slice(0, 2).trim(), path: line.slice(3) });
	}
	return { branch: branch.output.trim(), ahead, behind, files };
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
