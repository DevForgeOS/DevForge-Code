/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { LOOPBACK_HOST } from '../runtime/config.ts';

export interface MockAccount {
	readonly token: string;
	readonly refreshToken: string;
	readonly role: 'platform_admin' | 'org_admin' | 'member' | 'viewer';
	readonly permissions: readonly string[];
	readonly subject: string;
	readonly email: string;
	readonly displayName: string;
}

export interface MockDevForgeServer {
	readonly url: string;
	readonly member: MockAccount;
	readonly admin: MockAccount;
	readonly viewer: MockAccount;
	close(): Promise<void>;
}

interface PendingLogin {
	readonly challenge: string;
	readonly redirectUri: string;
	readonly account: MockAccount;
}

export async function startMockDevForgeServer(): Promise<MockDevForgeServer> {
	const member: MockAccount = {
		token: 'dfs_member_access',
		refreshToken: 'dfs_member_refresh',
		role: 'member',
		permissions: ['measurements:self', 'devspaces:self'],
		subject: 'member-1',
		email: 'member@example.test',
		displayName: 'Member One'
	};
	const admin: MockAccount = {
		token: 'dfs_admin_access',
		refreshToken: 'dfs_admin_refresh',
		role: 'platform_admin',
		permissions: ['measurements:self', 'measurements:org', 'measurements:fleet', 'devspaces:operate'],
		subject: 'admin-1',
		email: 'admin@example.test',
		displayName: 'Admin One'
	};
	const viewer: MockAccount = {
		token: 'dfs_viewer_access',
		refreshToken: 'dfs_viewer_refresh',
		role: 'viewer',
		permissions: ['measurements:self'],
		subject: 'viewer-1',
		email: 'viewer@example.test',
		displayName: 'Viewer One'
	};
	const accounts = [member, admin, viewer];
	const codes = new Map<string, PendingLogin>();
	const issued = new Map<string, MockAccount>(accounts.map(account => [account.token, account]));
	const refresh = new Map<string, MockAccount>(accounts.map(account => [account.refreshToken, account]));

	const server = http.createServer((req, res) => {
		void handle(req, res).catch(() => {
			if (!res.headersSent) {
				json(res, 500, { error: 'mock failed' });
			}
		});
	});

	async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
		if (req.method === 'GET' && url.pathname === '/api/v1/health') {
			json(res, 200, {
				status: 'ok',
				version: '1.0.0',
				deploymentProfile: 'standalone',
				authModes: ['nomen', 'oidc'],
				brandName: 'DevForgeOS'
			});
			return;
		}
		if (req.method === 'GET' && url.pathname === '/api/v1/auth/providers') {
			json(res, 200, {
				providers: [
					{ id: 'nomen', kind: 'nomen', loginPath: '/auth/nomen/login', displayName: 'Nomen' },
					{ id: 'saas', kind: 'oidc', loginPath: '/auth/oidc/login', displayName: 'SaaS OIDC' }
				]
			});
			return;
		}
		if (req.method === 'GET' && (url.pathname === '/auth/nomen/login' || url.pathname === '/auth/oidc/login')) {
			const redirectUri = url.searchParams.get('redirect_uri') || '';
			const state = url.searchParams.get('state') || '';
			const challenge = url.searchParams.get('code_challenge') || '';
			if (!redirectUri.startsWith(`http://${LOOPBACK_HOST}:`) || !state || !challenge) {
				json(res, 400, { error: 'loopback PKCE login required' });
				return;
			}
			const code = randomBytes(12).toString('base64url');
			codes.set(code, { challenge, redirectUri, account: member });
			const next = new URL(redirectUri);
			next.searchParams.set('code', code);
			next.searchParams.set('state', state);
			res.writeHead(302, { location: next.toString() });
			res.end();
			return;
		}
		if (req.method === 'POST' && url.pathname === '/api/v1/auth/token') {
			const body = await readBody(req);
			const code = stringField(body, 'code');
			const verifier = stringField(body, 'code_verifier') || stringField(body, 'codeVerifier');
			const pending = code ? codes.get(code) : undefined;
			if (!pending || !verifier || createHash('sha256').update(verifier).digest('base64url') !== pending.challenge) {
				json(res, 400, { error: 'invalid grant' });
				return;
			}
			codes.delete(code || '');
			json(res, 200, tokenResponse(pending.account));
			return;
		}
		if (req.method === 'POST' && url.pathname === '/api/v1/auth/token/refresh') {
			const body = await readBody(req);
			const refreshToken = stringField(body, 'refreshToken') || stringField(body, 'refresh_token');
			const account = refreshToken ? refresh.get(refreshToken) : undefined;
			if (!account) {
				json(res, 401, { error: 'invalid refresh token' });
				return;
			}
			json(res, 200, tokenResponse(account));
			return;
		}
		const account = accountFrom(req, issued);
		if (!account) {
			json(res, 401, { error: 'sign in required' });
			return;
		}
		if (req.method === 'GET' && url.pathname === '/api/v1/me') {
			json(res, 200, {
				subject: account.subject,
				email: account.email,
				displayName: account.displayName,
				role: account.role,
				permissions: account.permissions,
				orgs: [{ id: 'org-1', slug: 'acme', name: 'Acme', role: account.role }]
			});
			return;
		}
		if (req.method === 'GET' && url.pathname === '/api/v1/devspaces') {
			json(res, 200, {
				devspaces: [{
					id: 'ds-1',
					name: 'alpha',
					status: 'running',
					orgId: 'org-1',
					cpuUsed: 0.4,
					cpuLimit: 2,
					memoryUsedMiB: 512,
					memoryMiB: 2048
				}]
			});
			return;
		}
		const connectMatch = /^\/api\/v1\/devspaces\/([^/]+)\/connect$/.exec(url.pathname);
		if (req.method === 'GET' && connectMatch) {
			const id = decodeURIComponent(connectMatch[1]);
			const origin = `http://${LOOPBACK_HOST}:${(server.address() as { port: number }).port}`;
			json(res, 200, {
				devspaceId: id,
				name: 'alpha',
				orgId: 'org-1',
				browserIdeUrl: `${origin}/ide/${id}/`,
				publicIdeUrl: `${origin}/ide/${id}/`,
				mcpUrl: `${origin}/mcp/${id}/`,
				deepLink: `vscode://devforge.devforge-mcp/connect?server=${encodeURIComponent(origin)}&devspace=${encodeURIComponent(id)}`,
				sshCertEndpoint: `${origin}/api/v1/devspaces/${id}/ssh-cert`,
				bridgeCommand: `shippin-bridge proxy ${id}`,
				sshConfigBlock: `Host devforge-alpha\n  HostName ${id}\n  User devspace\n  ProxyCommand shippin-bridge proxy ${id}\n`,
				bridgeConfigured: true
			});
			return;
		}
		const certMatch = /^\/api\/v1\/devspaces\/([^/]+)\/ssh-cert$/.exec(url.pathname);
		if (req.method === 'POST' && certMatch) {
			const body = await readBody(req);
			if (!stringField(body, 'publicKey')) {
				json(res, 400, { error: 'public key is invalid' });
				return;
			}
			json(res, 200, {
				certificate: 'ssh-ed25519-cert-v01@openssh.com AAAATESTCERT',
				expiresAt: new Date(Date.now() + 300_000).toISOString(),
				principal: 'devspace',
				hostCa: 'ssh-ed25519 AAAATESTCA devforge-host-ca'
			});
			return;
		}
		if (req.method === 'GET' && url.pathname === '/api/v1/measurements/summary') {
			const scope = url.searchParams.get('scope') || 'self';
			if (!allowScope(account, scope)) {
				json(res, 403, { error: 'RBAC denied', requiredPermission: `measurements:${scope}` });
				return;
			}
			json(res, 200, {
				scope,
				window: url.searchParams.get('window') || '24h',
				metrics: { cpuUsed: 0.4, memoryUsedMiB: 512, idleDevspaces: 1 },
				recommendations: [{ devspaceId: 'ds-1', action: 'stop_idle', reason: 'idle for 45m' }]
			});
			return;
		}
		if (req.method === 'GET' && url.pathname === '/api/v1/measurements/series') {
			const scope = url.searchParams.get('scope') || 'self';
			if (!allowScope(account, scope)) {
				json(res, 403, { error: 'RBAC denied', requiredPermission: `measurements:${scope}` });
				return;
			}
			json(res, 200, {
				scope,
				window: url.searchParams.get('window') || '1h',
				devspaceId: url.searchParams.get('devspaceId'),
				buckets: [{ at: '2026-12-20T22:00:00Z', cpuUsed: 0.3, memoryUsedMiB: 480 }]
			});
			return;
		}
		const optimizeMatch = /^\/api\/v1\/devspaces\/([^/]+)\/optimize$/.exec(url.pathname);
		if (req.method === 'POST' && optimizeMatch) {
			if (account.role === 'viewer') {
				json(res, 403, { error: 'RBAC denied', requiredPermission: 'devspaces:operate' });
				return;
			}
			const body = await readBody(req);
			json(res, 200, { devspaceId: decodeURIComponent(optimizeMatch[1]), action: body.action, applied: true });
			return;
		}
		json(res, 404, { error: 'not found' });
	}

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, LOOPBACK_HOST, () => resolve());
	});
	const port = (server.address() as { port: number }).port;
	return {
		url: `http://${LOOPBACK_HOST}:${port}`,
		member,
		admin,
		viewer,
		close: () => new Promise(resolve => server.close(() => resolve()))
	};
}

function allowScope(account: MockAccount, scope: string): boolean {
	return account.permissions.includes(`measurements:${scope}`);
}

function tokenResponse(account: MockAccount): Record<string, unknown> {
	return {
		access_token: account.token,
		refresh_token: account.refreshToken,
		token_type: 'Bearer',
		expires_in: 300
	};
}

function accountFrom(req: http.IncomingMessage, issued: Map<string, MockAccount>): MockAccount | undefined {
	const header = req.headers.authorization || '';
	const match = /^Bearer\s+(\S+)$/i.exec(header);
	return match ? issued.get(match[1]) : undefined;
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	const raw = Buffer.concat(chunks).toString('utf8');
	if (!raw) {
		return {};
	}
	if (raw.startsWith('{')) {
		return JSON.parse(raw) as Record<string, unknown>;
	}
	return Object.fromEntries(new URLSearchParams(raw));
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	return typeof value === 'string' && value ? value : undefined;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
	const payload = JSON.stringify(body);
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(payload);
}
