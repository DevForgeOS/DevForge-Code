/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

export interface AuditEntry {
	readonly id: number;
	readonly at: string;
	readonly client: string;
	readonly tool: string;
	readonly argsSummary: string;
	readonly ok: boolean;
	readonly error?: string;
}

export class AuditLog {
	private nextId = 1;
	private readonly entries: AuditEntry[] = [];
	private readonly capacity: number;

	constructor(capacity = 200) {
		this.capacity = capacity;
	}

	record(input: Omit<AuditEntry, 'id' | 'at'> & { at?: string }): AuditEntry {
		const entry: AuditEntry = {
			id: this.nextId++,
			at: input.at ?? new Date().toISOString(),
			client: input.client,
			tool: input.tool,
			argsSummary: input.argsSummary.slice(0, 240),
			ok: input.ok,
			...(input.error ? { error: input.error.slice(0, 240) } : {})
		};
		this.entries.push(entry);
		if (this.entries.length > this.capacity) {
			this.entries.splice(0, this.entries.length - this.capacity);
		}
		return entry;
	}

	recent(limit: number): readonly AuditEntry[] {
		const count = Math.max(0, Math.min(limit, this.entries.length));
		return this.entries.slice(this.entries.length - count).reverse();
	}
}
