/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

export interface TextSearchHit {
	readonly path: string;
	readonly line: number;
	readonly text: string;
}

export interface SymbolHit {
	readonly name: string;
	readonly kind: string;
	readonly path: string;
	readonly line: number;
	readonly character: number;
}

export interface EditorTab {
	readonly path: string;
	readonly languageId: string;
	readonly dirty: boolean;
	readonly active: boolean;
}

export interface DiagnosticHit {
	readonly path: string;
	readonly severity: 'error' | 'warning' | 'info' | 'hint';
	readonly message: string;
	readonly line: number;
	readonly character: number;
}

export interface TextEdit {
	readonly path: string;
	readonly startLine: number;
	readonly startCharacter: number;
	readonly endLine: number;
	readonly endCharacter: number;
	readonly newText: string;
}

export interface TaskInfo {
	readonly label: string;
	readonly source: string;
	readonly group?: string;
}

export interface CommandResult {
	readonly exitCode: number;
	readonly output: string;
	readonly truncated: boolean;
}

export interface GitFileStatus {
	readonly path: string;
	readonly status: string;
}

export interface GitStatus {
	readonly branch: string;
	readonly ahead: number;
	readonly behind: number;
	readonly files: readonly GitFileStatus[];
	readonly detail?: string;
}

export interface DevForgeHost {
	roots(): Promise<readonly string[]>;
	textSearch(query: string, glob: string | undefined, maxResults: number): Promise<readonly TextSearchHit[]>;
	documentSymbols(filePath: string): Promise<readonly SymbolHit[]>;
	workspaceSymbols(query: string): Promise<readonly SymbolHit[]>;
	definition(filePath: string, line: number, character: number): Promise<readonly SymbolHit[]>;
	references(filePath: string, line: number, character: number): Promise<readonly SymbolHit[]>;
	hover(filePath: string, line: number, character: number): Promise<string>;
	openEditors(): Promise<readonly EditorTab[]>;
	readRange(filePath: string, startLine: number, endLine: number): Promise<{ path: string; startLine: number; endLine: number; text: string }>;
	diagnostics(filePath: string | undefined): Promise<readonly DiagnosticHit[]>;
	applyEdit(edits: readonly TextEdit[]): Promise<{ applied: number }>;
	formatDocument(filePath: string): Promise<{ changed: boolean }>;
	listTasks(): Promise<readonly TaskInfo[]>;
	runTask(label: string): Promise<{ started: boolean }>;
	runCommand(command: string, args: readonly string[], cwd: string | undefined, timeoutMs: number, maxBytes: number): Promise<CommandResult>;
	gitStatus(): Promise<GitStatus>;
	gitDiff(filePath: string | undefined, staged: boolean): Promise<{ diff: string; truncated: boolean }>;
	gitBranch(): Promise<{ branch: string }>;
	executeCommand(command: string, args: readonly unknown[]): Promise<{ executed: boolean }>;
	openFile(filePath: string, line: number | undefined): Promise<{ opened: boolean; path: string; line?: number }>;
	revealPane(pane: string): Promise<{ revealed: boolean; pane: string }>;
}
