/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import * as vscode from 'vscode';
import type { CommandResult, DevForgeHost, DiagnosticHit, SymbolHit, TextEdit } from './contract.ts';
import { resolveInsideRoots } from './pathGuard.ts';
import { PANE_COMMANDS } from '../tools/catalog.ts';

interface GitChange {
	readonly uri: { fsPath: string };
	readonly status: number;
}

interface GitRepository {
	readonly rootUri: { fsPath: string };
	readonly state: {
		readonly HEAD?: { name?: string; ahead?: number; behind?: number };
		readonly workingTreeChanges: readonly GitChange[];
		readonly indexChanges: readonly GitChange[];
	};
	diff(cached?: boolean): Promise<string>;
}

interface GitApi {
	readonly repositories: readonly GitRepository[];
}

export function createVscodeHost(): DevForgeHost {
	return {
		async roots() {
			return (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
		},
		async textSearch(query, glob, maxResults) {
			const roots = await rootsOf();
			return searchWithRipgrep(roots, query, glob, maxResults);
		},
		async documentSymbols(filePath) {
			const uri = vscode.Uri.file(filePath);
			const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[] | vscode.SymbolInformation[]>('vscode.executeDocumentSymbolProvider', uri);
			return flattenSymbols(symbols ?? [], filePath);
		},
		async workspaceSymbols(query) {
			const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', query);
			return (symbols ?? []).slice(0, 100).map(symbol => ({
				name: symbol.name,
				kind: vscode.SymbolKind[symbol.kind] ?? 'symbol',
				path: symbol.location.uri.fsPath,
				line: symbol.location.range.start.line + 1,
				character: symbol.location.range.start.character + 1
			}));
		},
		async definition(filePath, line, character) {
			return locations(filePath, line, character, 'vscode.executeDefinitionProvider');
		},
		async references(filePath, line, character) {
			return locations(filePath, line, character, 'vscode.executeReferenceProvider');
		},
		async hover(filePath, line, character) {
			const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', vscode.Uri.file(filePath), position(line, character));
			const parts = (hovers ?? []).flatMap(hover => hover.contents.map(content => typeof content === 'string' ? content : content.value));
			return parts.join('\n').slice(0, 4_000);
		},
		async openEditors() {
			return vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => {
				const input = tab.input;
				const file = input && typeof input === 'object' && 'uri' in input ? (input as { uri?: vscode.Uri }).uri?.fsPath : undefined;
				return { path: file || tab.label, languageId: '', dirty: tab.isDirty, active: tab.isActive };
			}));
		},
		async readRange(filePath, startLine, endLine) {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
			const start = Math.max(0, startLine - 1);
			const end = Math.min(document.lineCount - 1, endLine - 1);
			const text = document.getText(new vscode.Range(start, 0, end, document.lineAt(end).text.length));
			return { path: filePath, startLine, endLine, text };
		},
		async diagnostics(filePath) {
			if (filePath) {
				return vscode.languages.getDiagnostics(vscode.Uri.file(filePath)).map(item => ({ ...diagnosticHit(item), path: filePath }));
			}
			return vscode.languages.getDiagnostics().flatMap(([uri, list]) => list.map(item => ({ ...diagnosticHit(item), path: uri.fsPath })));
		},
		async applyEdit(edits) {
			const workspaceEdit = new vscode.WorkspaceEdit();
			for (const edit of edits) {
				workspaceEdit.replace(vscode.Uri.file(edit.path), rangeOf(edit), edit.newText);
			}
			const applied = await vscode.workspace.applyEdit(workspaceEdit);
			if (!applied) {
				throw new Error('the workbench rejected the edit');
			}
			return { applied: edits.length };
		},
		async formatDocument(filePath) {
			const uri = vscode.Uri.file(filePath);
			const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', uri, { tabSize: 4, insertSpaces: false });
			if (!edits || edits.length === 0) {
				return { changed: false };
			}
			const workspaceEdit = new vscode.WorkspaceEdit();
			workspaceEdit.set(uri, edits);
			await vscode.workspace.applyEdit(workspaceEdit);
			return { changed: true };
		},
		async listTasks() {
			const tasks = await vscode.tasks.fetchTasks();
			return tasks.map(task => ({ label: task.name, source: task.source, ...(task.group?.id ? { group: task.group.id } : {}) }));
		},
		async runTask(label) {
			const tasks = await vscode.tasks.fetchTasks();
			const task = tasks.find(item => item.name === label);
			if (!task) {
				throw new Error(`unknown task ${label}`);
			}
			await vscode.tasks.executeTask(task);
			return { started: true };
		},
		runCommand(command, args, cwd, timeoutMs, maxBytes) {
			return spawnBounded(command, args, cwd, timeoutMs, maxBytes);
		},
		async gitStatus() {
			const repository = await gitRepository();
			if (!repository) {
				return gitFromCli();
			}
			const files = [...repository.state.indexChanges, ...repository.state.workingTreeChanges].map(change => ({
				path: change.uri.fsPath,
				status: String(change.status)
			}));
			return {
				branch: repository.state.HEAD?.name || '',
				ahead: repository.state.HEAD?.ahead || 0,
				behind: repository.state.HEAD?.behind || 0,
				files
			};
		},
		async gitDiff(filePath, staged) {
			const repository = await gitRepository();
			if (repository && !filePath) {
				const diff = await repository.diff(staged);
				return { diff: diff.slice(0, 16_000), truncated: diff.length > 16_000 };
			}
			const argv = ['diff', '--no-ext-diff', ...(staged ? ['--cached'] : []), '--', ...(filePath ? [filePath] : [])];
			const result = await spawnBounded('git', argv, (await rootsOf())[0], 10_000, 16_000);
			return { diff: result.output, truncated: result.truncated };
		},
		async gitBranch() {
			const repository = await gitRepository();
			if (repository?.state.HEAD?.name) {
				return { branch: repository.state.HEAD.name };
			}
			const result = await spawnBounded('git', ['rev-parse', '--abbrev-ref', 'HEAD'], (await rootsOf())[0], 5_000, 200);
			return { branch: result.exitCode === 0 ? result.output.trim() : '' };
		},
		async executeCommand(command, args) {
			await vscode.commands.executeCommand(command, ...args);
			return { executed: true };
		},
		async openFile(filePath, line) {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
			const selection = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
			await vscode.window.showTextDocument(document, selection ? { selection, preview: false } : { preview: false });
			return line === undefined ? { opened: true, path: filePath } : { opened: true, path: filePath, line };
		},
		async revealPane(pane) {
			const command = PANE_COMMANDS[pane];
			if (!command) {
				throw new Error('unknown pane');
			}
			await vscode.commands.executeCommand(command);
			return { revealed: true, pane };
		}
	};
}

async function rootsOf(): Promise<string[]> {
	const roots = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
	if (roots.length === 0) {
		throw new Error('no workspace root');
	}
	return roots;
}

async function locations(filePath: string, line: number, character: number, command: string): Promise<SymbolHit[]> {
	const result = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(command, vscode.Uri.file(filePath), position(line, character));
	return (result ?? []).slice(0, 50).map(item => {
		const uri = 'targetUri' in item ? item.targetUri : item.uri;
		const range = 'targetRange' in item ? item.targetRange : item.range;
		return { name: '', kind: 'location', path: uri.fsPath, line: range.start.line + 1, character: range.start.character + 1 };
	});
}

function flattenSymbols(symbols: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[], filePath: string): SymbolHit[] {
	const hits: SymbolHit[] = [];
	for (const symbol of symbols) {
		if ('children' in symbol) {
			hits.push({
				name: symbol.name,
				kind: vscode.SymbolKind[symbol.kind] ?? 'symbol',
				path: filePath,
				line: symbol.selectionRange.start.line + 1,
				character: symbol.selectionRange.start.character + 1
			});
			hits.push(...flattenSymbols(symbol.children, filePath));
		} else {
			hits.push({
				name: symbol.name,
				kind: vscode.SymbolKind[symbol.kind] ?? 'symbol',
				path: symbol.location.uri.fsPath,
				line: symbol.location.range.start.line + 1,
				character: symbol.location.range.start.character + 1
			});
		}
	}
	return hits;
}

function diagnosticHit(item: vscode.Diagnostic): DiagnosticHit {
	const severity = item.severity === vscode.DiagnosticSeverity.Error ? 'error'
		: item.severity === vscode.DiagnosticSeverity.Warning ? 'warning'
			: item.severity === vscode.DiagnosticSeverity.Information ? 'info' : 'hint';
	return {
		path: '',
		severity,
		message: item.message,
		line: item.range.start.line + 1,
		character: item.range.start.character + 1
	};
}

function position(line: number, character: number): vscode.Position {
	return new vscode.Position(Math.max(0, line - 1), Math.max(0, character - 1));
}

function rangeOf(edit: TextEdit): vscode.Range {
	return new vscode.Range(Math.max(0, edit.startLine - 1), Math.max(0, edit.startCharacter - 1), Math.max(0, edit.endLine - 1), Math.max(0, edit.endCharacter - 1));
}

async function gitRepository(): Promise<GitRepository | undefined> {
	const extension = vscode.extensions.getExtension('vscode.git');
	if (!extension) {
		return undefined;
	}
	if (!extension.isActive) {
		await extension.activate();
	}
	const api = (extension.exports as { getAPI?: (version: number) => GitApi }).getAPI?.(1);
	return api?.repositories[0];
}

async function gitFromCli(): Promise<{ branch: string; ahead: number; behind: number; files: { path: string; status: string }[]; detail?: string }> {
	const roots = await rootsOf();
	const branch = await spawnBounded('git', ['rev-parse', '--abbrev-ref', 'HEAD'], roots[0], 5_000, 200);
	if (branch.exitCode !== 0) {
		return { branch: '', ahead: 0, behind: 0, files: [], detail: 'git unavailable' };
	}
	const status = await spawnBounded('git', ['status', '--porcelain'], roots[0], 5_000, 16_000);
	const files = status.output.split(/\r?\n/).filter(Boolean).map(line => ({ status: line.slice(0, 2).trim(), path: line.slice(3) }));
	return { branch: branch.output.trim(), ahead: 0, behind: 0, files };
}

function searchWithRipgrep(roots: readonly string[], query: string, glob: string | undefined, maxResults: number): Promise<Array<{ path: string; line: number; text: string }>> {
	const args = ['--json', '-n', '--max-count', String(maxResults), '-g', '!.git/**', '-g', '!node_modules/**', '-g', '!out/**'];
	if (glob) {
		args.push('-g', glob);
	}
	args.push('--', query);
	return new Promise(resolve => {
		const hits: Array<{ path: string; line: number; text: string }> = [];
		const child = spawn('rg', [...args, ...roots], { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
		let buffer = '';
		child.stdout?.on('data', (chunk: Buffer) => {
			buffer += chunk.toString('utf8');
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? '';
			for (const line of lines) {
				if (!line || hits.length >= maxResults) {
					continue;
				}
				try {
					const event = JSON.parse(line) as { type?: string; data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } } };
					if (event.type === 'match' && event.data?.path?.text && event.data.line_number) {
						const file = resolveInsideRoots(event.data.path.text, roots);
						hits.push({ path: file, line: event.data.line_number, text: (event.data.lines?.text || '').trimEnd().slice(0, 240) });
					}
				} catch {
					// ignore malformed rg rows
				}
			}
		});
		child.on('close', () => resolve(hits.slice(0, maxResults)));
		child.on('error', () => resolve([]));
	});
}

function spawnBounded(command: string, args: readonly string[], cwd: string | undefined, timeoutMs: number, maxBytes: number): Promise<CommandResult> {
	return new Promise(resolve => {
		if (!cwd) {
			resolve({ exitCode: 1, output: 'no workspace root', truncated: false });
			return;
		}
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
