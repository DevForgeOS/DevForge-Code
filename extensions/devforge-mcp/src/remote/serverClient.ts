/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { authorizeWithLoopback } from '../auth/loopbackOAuth.ts';
import { normalizeServerUrl, readTokenSet, signInWithLoopback, type ServerTokenSet } from './serverSignIn.ts';
import { parseStoredTokens, SERVER_TOKEN_KEY, type StoredServerTokens, type TokenVault } from './tokenVault.ts';

export type MeasurementScope = 'self' | 'org' | 'fleet';
export type MeasurementWindow = '1h' | '24h' | '7d';
export type OptimizeAction = 'stop_idle' | 'rightsize';
export type DevForgeRole = 'platform_admin' | 'org_admin' | 'member' | 'viewer';

export interface AuthProvider {
	readonly id: string;
	readonly kind: 'nomen' | 'oidc' | 'local';
	readonly loginPath: string;
	readonly displayName: string;
}

export interface ServerHealth {
	readonly status: string;
	readonly version: string;
	readonly deploymentProfile: string;
	readonly authModes: readonly string[];
	readonly brandName: string;
	readonly issuer?: string;
}

export interface ServerDiscovery {
	readonly health: ServerHealth;
	readonly providers: readonly AuthProvider[];
}

export interface OrgMembership {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly role: string;
}

export interface ServerIdentity {
	readonly subject: string;
	readonly email: string;
	readonly displayName: string;
	readonly role: DevForgeRole;
	readonly permissions: readonly string[];
	readonly orgs: readonly OrgMembership[];
}

export interface RemoteDevSpace {
	readonly id: string;
	readonly name: string;
	readonly status: string;
	readonly orgId: string;
	readonly cpuUsed: number;
	readonly cpuLimit: number;
	readonly memoryUsedMiB: number;
	readonly memoryMiB: number;
}

export interface ConnectInfo {
	readonly devspaceId: string;
	readonly name: string;
	readonly orgId: string;
	readonly browserIdeUrl: string;
	readonly publicIdeUrl: string;
	readonly mcpUrl: string;
	readonly deepLink: string;
	readonly sshCertEndpoint: string;
	readonly bridgeCommand: string;
	readonly sshConfigBlock: string;
	readonly bridgeConfigured: boolean;
	readonly sshUser: string;
}

export interface SshCertificate {
	readonly certificate: string;
	readonly expiresAt: string;
	readonly principal: string;
	readonly hostCa?: string;
}

export interface MeasurementsSummary {
	readonly scope: MeasurementScope;
	readonly window: MeasurementWindow;
	readonly orgId?: string;
	readonly metrics: Readonly<Record<string, unknown>>;
	readonly recommendations: readonly unknown[];
}

export interface MeasurementsSeries {
	readonly scope: MeasurementScope;
	readonly window: MeasurementWindow;
	readonly devspaceId?: string;
	readonly buckets: readonly unknown[];
}

export interface OptimizeResult {
	readonly devspaceId: string;
	readonly action: OptimizeAction;
	readonly applied: boolean;
	readonly detail?: string;
}

export class DevForgeServerError extends Error {
	readonly status: number;
	readonly requiredPermission?: string;

	constructor(message: string, status: number, requiredPermission?: string) {
		super(message);
		this.name = 'DevForgeServerError';
		this.status = status;
		if (requiredPermission) {
			this.requiredPermission = requiredPermission;
		}
	}
}

export interface DevForgeServerClientOptions {
	readonly serverUrl: string;
	readonly vault: TokenVault;
	readonly fetchImpl?: typeof fetch;
	readonly now?: () => number;
	readonly openUrl?: (url: string) => PromiseLike<unknown> | void;
}

const REFRESH_SKEW_MS = 60_000;

export class DevForgeServerClient {
	readonly serverUrl: string;
	private readonly vault: TokenVault;
	private readonly fetchImpl: typeof fetch;
	private readonly now: () => number;
	private readonly openUrl?: (url: string) => PromiseLike<unknown> | void;

	constructor(options: DevForgeServerClientOptions) {
		this.serverUrl = normalizeServerUrl(options.serverUrl);
		this.vault = options.vault;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.now = options.now ?? Date.now;
		this.openUrl = options.openUrl;
	}

	async discover(): Promise<ServerDiscovery> {
		const health = normalizeHealth(await this.getJson('/api/v1/health', false));
		let providers: AuthProvider[] = [];
		try {
			providers = normalizeProviders(await this.getJson('/api/v1/auth/providers', false), health);
		} catch (err) {
			if (!(err instanceof DevForgeServerError) || err.status !== 404) {
				throw err;
			}
			providers = normalizeProviders({}, health);
		}
		return { health, providers };
	}

	async signIn(options: { readonly openUrl?: (url: string) => PromiseLike<unknown> | void; readonly providerId?: string } = {}): Promise<StoredServerTokens> {
		const openUrl = options.openUrl ?? this.openUrl;
		if (!openUrl) {
			throw new DevForgeServerError('sign-in needs a browser opener', 400);
		}
		const discovery = await this.discover();
		const provider = pickProvider(discovery.providers, options.providerId);
		let tokens: ServerTokenSet;
		if (provider.kind === 'local') {
			throw new DevForgeServerError('this DevForge-Server only offers a local development login', 400);
		}
		try {
			tokens = await signInWithLoopback({
				serverUrl: this.serverUrl,
				loginPath: provider.loginPath,
				providerId: provider.kind === 'oidc' ? provider.id : undefined,
				fetchImpl: this.fetchImpl,
				openUrl
			});
		} catch (err) {
			if (!discovery.health.issuer) {
				throw err;
			}
			const fallback = await authorizeWithLoopback({
				issuer: discovery.health.issuer,
				clientId: 'devforge',
				scope: 'devforge:mcp',
				audience: 'devforge',
				fetchImpl: this.fetchImpl,
				openUrl
			});
			tokens = {
				accessToken: fallback.accessToken,
				tokenType: fallback.tokenType,
				...(typeof fallback.expiresIn === 'number' ? { expiresIn: fallback.expiresIn } : {})
			};
		}
		return this.storeTokens(tokens);
	}

	async refreshIfNeeded(): Promise<string> {
		const stored = await this.readTokens();
		if (!stored) {
			throw new DevForgeServerError('sign in to DevForge-Server first', 401);
		}
		if (stored.expiresAt && stored.expiresAt - this.now() > REFRESH_SKEW_MS) {
			return stored.accessToken;
		}
		if (!stored.refreshToken) {
			return stored.accessToken;
		}
		const refreshed = await this.refresh(stored.refreshToken);
		return refreshed.accessToken;
	}

	async refresh(refreshToken: string): Promise<StoredServerTokens> {
		const response = await this.fetchImpl(`${this.serverUrl}/api/v1/auth/token/refresh`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ refreshToken, refresh_token: refreshToken })
		});
		if (!response.ok) {
			throw await this.errorFrom(response);
		}
		return this.storeTokens(readTokenSet(await response.json()));
	}

	async me(): Promise<ServerIdentity> {
		try {
			return normalizeIdentity(await this.getJson('/api/v1/me', true));
		} catch (err) {
			if (!(err instanceof DevForgeServerError) || err.status !== 404) {
				throw err;
			}
			return identityFromSessions(await this.getJson('/api/v1/sessions', true));
		}
	}

	async listDevSpaces(): Promise<readonly RemoteDevSpace[]> {
		return normalizeDevSpaceList(await this.getJson('/api/v1/devspaces', true));
	}

	async connect(devspaceId: string): Promise<ConnectInfo> {
		return normalizeConnect(devspaceId, await this.getJson(`/api/v1/devspaces/${encodeURIComponent(devspaceId)}/connect`, true), this.serverUrl);
	}

	async issueSshCert(devspaceId: string, publicKey: string): Promise<SshCertificate> {
		const body = asRecord(await this.sendJson('POST', `/api/v1/devspaces/${encodeURIComponent(devspaceId)}/ssh-cert`, { publicKey }));
		const certificate = stringField(body, 'certificate');
		if (!certificate) {
			throw new DevForgeServerError('ssh-cert response missing certificate', 502);
		}
		const hostCa = stringField(body, 'hostCa') || stringField(body, 'hostCA') || stringField(body, 'userCa') || stringField(body, 'sshHostCA');
		return {
			certificate,
			expiresAt: stringField(body, 'expiresAt') || new Date(this.now() + 300_000).toISOString(),
			principal: stringField(body, 'principal') || 'devspace',
			...(hostCa ? { hostCa } : {})
		};
	}

	async measurementsSummary(input: { readonly scope: MeasurementScope; readonly window: MeasurementWindow; readonly orgId?: string }): Promise<MeasurementsSummary> {
		const query = new URLSearchParams({ scope: input.scope, window: input.window });
		if (input.orgId) {
			query.set('orgId', input.orgId);
		}
		const body = asRecord(await this.getJson(`/api/v1/measurements/summary?${query.toString()}`, true));
		return {
			scope: input.scope,
			window: input.window,
			...(input.orgId ? { orgId: input.orgId } : {}),
			metrics: asRecord(body.metrics ?? body),
			recommendations: Array.isArray(body.recommendations) ? body.recommendations : []
		};
	}

	async measurementsSeries(input: { readonly scope: MeasurementScope; readonly window: MeasurementWindow; readonly devspaceId?: string }): Promise<MeasurementsSeries> {
		const query = new URLSearchParams({ scope: input.scope, window: input.window });
		if (input.devspaceId) {
			query.set('devspaceId', input.devspaceId);
		}
		const body = asRecord(await this.getJson(`/api/v1/measurements/series?${query.toString()}`, true));
		return {
			scope: input.scope,
			window: input.window,
			...(input.devspaceId ? { devspaceId: input.devspaceId } : {}),
			buckets: Array.isArray(body.buckets) ? body.buckets : Array.isArray(body.series) ? body.series : []
		};
	}

	async optimize(devspaceId: string, input: { readonly action: OptimizeAction; readonly cpuLimit?: number; readonly memoryMiB?: number }): Promise<OptimizeResult> {
		const body = asRecord(await this.sendJson('POST', `/api/v1/devspaces/${encodeURIComponent(devspaceId)}/optimize`, input));
		return {
			devspaceId,
			action: input.action,
			applied: body.applied !== false,
			...(typeof body.detail === 'string' ? { detail: body.detail } : {})
		};
	}

	async signOut(): Promise<void> {
		await this.vault.delete(SERVER_TOKEN_KEY);
	}

	async currentTokens(): Promise<StoredServerTokens | undefined> {
		return this.readTokens();
	}

	private async storeTokens(tokens: ServerTokenSet): Promise<StoredServerTokens> {
		const stored: StoredServerTokens = {
			serverUrl: this.serverUrl,
			accessToken: tokens.accessToken,
			tokenType: tokens.tokenType,
			...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
			...(typeof tokens.expiresIn === 'number' ? { expiresAt: this.now() + tokens.expiresIn * 1000 } : {})
		};
		await this.vault.store(SERVER_TOKEN_KEY, JSON.stringify(stored));
		return stored;
	}

	private async readTokens(): Promise<StoredServerTokens | undefined> {
		const stored = parseStoredTokens(await this.vault.get(SERVER_TOKEN_KEY));
		if (!stored || stored.serverUrl !== this.serverUrl) {
			return undefined;
		}
		return stored;
	}

	private async getJson(path: string, authenticated: boolean): Promise<unknown> {
		return this.sendJson('GET', path, undefined, authenticated);
	}

	private async sendJson(method: string, path: string, body?: unknown, authenticated = true): Promise<unknown> {
		const headers: Record<string, string> = { accept: 'application/json' };
		if (body !== undefined) {
			headers['content-type'] = 'application/json';
		}
		if (authenticated) {
			headers.authorization = `Bearer ${await this.refreshIfNeeded()}`;
		}
		const response = await this.fetchImpl(`${this.serverUrl}${path}`, {
			method,
			headers,
			...(body !== undefined ? { body: JSON.stringify(body) } : {})
		});
		if (response.status === 401 && authenticated) {
			const stored = await this.readTokens();
			if (stored?.refreshToken) {
				await this.refresh(stored.refreshToken);
				headers.authorization = `Bearer ${await this.refreshIfNeeded()}`;
				const retry = await this.fetchImpl(`${this.serverUrl}${path}`, {
					method,
					headers,
					...(body !== undefined ? { body: JSON.stringify(body) } : {})
				});
				if (!retry.ok) {
					throw await this.errorFrom(retry);
				}
				return retry.json();
			}
		}
		if (!response.ok) {
			throw await this.errorFrom(response);
		}
		if (response.status === 204) {
			return {};
		}
		return response.json();
	}

	private async errorFrom(response: Response): Promise<DevForgeServerError> {
		let message = `DevForge-Server returned ${response.status}`;
		let requiredPermission: string | undefined;
		try {
			const body = asRecord(await response.json());
			if (typeof body.error === 'string' && body.error) {
				message = body.error;
			} else if (typeof body.message === 'string' && body.message) {
				message = body.message;
			}
			requiredPermission = stringField(body, 'requiredPermission') || stringField(body, 'permission');
		} catch {
			// Keep the status text when the body is not JSON.
		}
		if (response.status === 403 && requiredPermission) {
			message = `${message} (requires ${requiredPermission})`;
		}
		return new DevForgeServerError(message, response.status, requiredPermission);
	}
}

export function pickProvider(providers: readonly AuthProvider[], providerId?: string): AuthProvider {
	if (providerId) {
		const match = providers.find(provider => provider.id === providerId);
		if (match) {
			return match;
		}
	}
	const preferred = providers.find(provider => provider.kind === 'nomen')
		?? providers.find(provider => provider.kind === 'oidc')
		?? providers[0];
	if (!preferred) {
		return { id: 'nomen', kind: 'nomen', loginPath: '/auth/nomen/login', displayName: 'Nomen' };
	}
	return preferred;
}

function normalizeHealth(value: unknown): ServerHealth {
	const body = asRecord(value);
	const authModes = Array.isArray(body.authModes)
		? body.authModes.filter((item): item is string => typeof item === 'string')
		: typeof body.authMode === 'string' ? [body.authMode] : [];
	return {
		status: stringField(body, 'status') || 'ok',
		version: stringField(body, 'version') || '',
		deploymentProfile: stringField(body, 'deploymentProfile') || stringField(body, 'runtime') || '',
		authModes,
		brandName: stringField(body, 'brandName') || 'DevForgeOS',
		...(stringField(body, 'issuer') ? { issuer: stringField(body, 'issuer') } : {})
	};
}

function normalizeProviders(value: unknown, health: ServerHealth): AuthProvider[] {
	const body = asRecord(value);
	const raw = Array.isArray(value) ? value : Array.isArray(body.providers) ? body.providers : Array.isArray(body.methods) ? body.methods : [];
	const providers: AuthProvider[] = [];
	for (const item of raw) {
		if (typeof item === 'string') {
			providers.push(providerFromMode(item));
			continue;
		}
		const record = asRecord(item);
		const id = stringField(record, 'id') || stringField(record, 'name') || stringField(record, 'kind');
		if (!id) {
			continue;
		}
		const kind = providerKind(stringField(record, 'kind') || stringField(record, 'type') || id);
		providers.push({
			id,
			kind,
			loginPath: stringField(record, 'loginPath') || stringField(record, 'loginUrl') || defaultLoginPath(kind),
			displayName: stringField(record, 'displayName') || stringField(record, 'name') || id
		});
	}
	if (providers.length === 0) {
		for (const mode of health.authModes) {
			providers.push(providerFromMode(mode));
		}
	}
	if (providers.length === 0 && health.issuer) {
		providers.push(providerFromMode('nomen'));
	}
	return providers;
}

function providerFromMode(mode: string): AuthProvider {
	const kind = providerKind(mode);
	return { id: kind === 'oidc' ? mode : kind, kind, loginPath: defaultLoginPath(kind), displayName: kind === 'nomen' ? 'Nomen' : mode };
}

function providerKind(value: string): AuthProvider['kind'] {
	const lower = value.toLowerCase();
	if (lower.includes('nomen')) {
		return 'nomen';
	}
	if (lower.includes('local')) {
		return 'local';
	}
	return 'oidc';
}

function defaultLoginPath(kind: AuthProvider['kind']): string {
	if (kind === 'oidc') {
		return '/auth/oidc/login';
	}
	return '/auth/nomen/login';
}

function normalizeIdentity(value: unknown): ServerIdentity {
	const body = asRecord(value);
	const orgs = Array.isArray(body.orgs) ? body.orgs.map(item => {
		const org = asRecord(item);
		return {
			id: stringField(org, 'id') || '',
			slug: stringField(org, 'slug') || '',
			name: stringField(org, 'name') || '',
			role: stringField(org, 'role') || ''
		};
	}) : [];
	return {
		subject: stringField(body, 'subject') || '',
		email: stringField(body, 'email') || '',
		displayName: stringField(body, 'displayName') || stringField(body, 'email') || stringField(body, 'subject') || '',
		role: normalizeRole(stringField(body, 'role') || ''),
		permissions: Array.isArray(body.permissions) ? body.permissions.filter((item): item is string => typeof item === 'string') : [],
		orgs
	};
}

function identityFromSessions(value: unknown): ServerIdentity {
	const body = asRecord(value);
	const principal = asRecord(body.principal);
	const roles = Array.isArray(principal.roles) ? principal.roles.filter((item): item is string => typeof item === 'string') : [];
	const operator = principal.operator === true;
	return {
		subject: stringField(principal, 'subject') || '',
		email: stringField(principal, 'email') || '',
		displayName: stringField(principal, 'email') || stringField(principal, 'subject') || '',
		role: operator ? 'org_admin' : 'member',
		permissions: operator ? ['devspaces:operate'] : ['devspaces:self'],
		orgs: roles.map(role => ({ id: role, slug: role, name: role, role }))
	};
}

function normalizeRole(value: string): DevForgeRole {
	const lower = value.toLowerCase();
	if (lower === 'platform_admin' || lower === 'org_admin' || lower === 'member' || lower === 'viewer') {
		return lower;
	}
	if (lower.includes('platform')) {
		return 'platform_admin';
	}
	if (lower.includes('admin') || lower.includes('operator')) {
		return 'org_admin';
	}
	if (lower.includes('view')) {
		return 'viewer';
	}
	return 'member';
}

function normalizeDevSpaceList(value: unknown): RemoteDevSpace[] {
	const body = asRecord(value);
	const raw = Array.isArray(value) ? value : Array.isArray(body.devspaces) ? body.devspaces : Array.isArray(body.items) ? body.items : [];
	return raw.map(item => {
		const space = asRecord(item);
		return {
			id: stringField(space, 'id') || stringField(space, 'devspaceId') || '',
			name: stringField(space, 'name') || stringField(space, 'id') || '',
			status: stringField(space, 'status') || 'unknown',
			orgId: stringField(space, 'orgId') || '',
			cpuUsed: numberField(space, 'cpuUsed') ?? 0,
			cpuLimit: numberField(space, 'cpuLimit') ?? 0,
			memoryUsedMiB: numberField(space, 'memoryUsedMiB') ?? 0,
			memoryMiB: numberField(space, 'memoryMiB') ?? 0
		};
	}).filter(space => space.id);
}

function normalizeConnect(devspaceId: string, value: unknown, serverUrl: string): ConnectInfo {
	const body = asRecord(value);
	const browserIdeUrl = stringField(body, 'browserIdeUrl') || stringField(body, 'browserUrl') || `${serverUrl}/ide/${devspaceId}/`;
	return {
		devspaceId: stringField(body, 'devspaceId') || devspaceId,
		name: stringField(body, 'name') || devspaceId,
		orgId: stringField(body, 'orgId') || '',
		browserIdeUrl,
		publicIdeUrl: stringField(body, 'publicIdeUrl') || browserIdeUrl,
		mcpUrl: stringField(body, 'mcpUrl') || `${serverUrl}/mcp/${devspaceId}/`,
		deepLink: stringField(body, 'deepLink') || '',
		sshCertEndpoint: stringField(body, 'sshCertEndpoint') || stringField(body, 'certUrl') || `${serverUrl}/api/v1/devspaces/${devspaceId}/ssh-cert`,
		bridgeCommand: stringField(body, 'bridgeCommand') || stringField(body, 'bridgeLogin') || '',
		sshConfigBlock: stringField(body, 'sshConfigBlock') || stringField(body, 'sshConfig') || '',
		bridgeConfigured: body.bridgeConfigured === true,
		sshUser: stringField(body, 'sshUser') || 'devspace'
	};
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {};
	}
	return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	return typeof value === 'string' && value ? value : undefined;
}

function numberField(body: Record<string, unknown>, key: string): number | undefined {
	const value = body[key];
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
