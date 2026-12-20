/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

export const SERVER_TOKEN_KEY = 'devforge.server.tokens';

export interface TokenVault {
	get(key: string): Promise<string | undefined>;
	store(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
}

export interface StoredServerTokens {
	readonly serverUrl: string;
	readonly accessToken: string;
	readonly refreshToken?: string;
	readonly expiresAt?: number;
	readonly tokenType: string;
}

export class MemoryTokenVault implements TokenVault {
	private readonly data = new Map<string, string>();

	async get(key: string): Promise<string | undefined> {
		return this.data.get(key);
	}

	async store(key: string, value: string): Promise<void> {
		this.data.set(key, value);
	}

	async delete(key: string): Promise<void> {
		this.data.delete(key);
	}
}

export function parseStoredTokens(raw: string | undefined): StoredServerTokens | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const value = JSON.parse(raw) as Partial<StoredServerTokens>;
		if (typeof value.serverUrl !== 'string' || typeof value.accessToken !== 'string' || !value.accessToken) {
			return undefined;
		}
		return {
			serverUrl: value.serverUrl,
			accessToken: value.accessToken,
			tokenType: typeof value.tokenType === 'string' && value.tokenType ? value.tokenType : 'Bearer',
			...(typeof value.refreshToken === 'string' && value.refreshToken ? { refreshToken: value.refreshToken } : {}),
			...(typeof value.expiresAt === 'number' ? { expiresAt: value.expiresAt } : {})
		};
	} catch {
		return undefined;
	}
}
