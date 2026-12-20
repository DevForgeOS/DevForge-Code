/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { AuditLog } from '../audit/ringBuffer.ts';
import { authorizeRequest, type AuthConfig } from '../auth/guard.ts';
import { bearerToken } from '../auth/sessionToken.ts';
import type { DevForgeHost } from '../host/contract.ts';
import type { RemoteBridge } from '../remote/remoteSession.ts';
import { LOOPBACK_HOST } from '../runtime/config.ts';
import { TOKEN_SAVING_INSTRUCTIONS } from '../setup/instructions.ts';
import { dispatchTool, listVisibleTools, type ToolCallResult } from '../tools/dispatch.ts';
import type { ToolGroup } from '../tools/catalog.ts';

const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-03-26'];
const SERVER_INFO = { name: 'devforge', version: '1.0.0' };

export interface McpHttpOptions {
	readonly hostBind: string;
	readonly port: number;
	readonly mode: 'local' | 'devspace';
	readonly auth: AuthConfig;
	readonly workspace: DevForgeHost;
	readonly groups: ReadonlySet<ToolGroup> | (() => ReadonlySet<ToolGroup>);
	readonly audit?: AuditLog;
	readonly publicBaseUrl?: string;
	readonly projectsRoot?: string;
	readonly remote?: RemoteBridge;
}

interface Session {
	readonly id: string;
	readonly client: string;
	protocol: string;
	seen: number;
}

export interface RunningMcpServer {
	readonly url: string;
	readonly port: number;
	readonly audit: AuditLog;
	sessionCount(): number;
	close(): Promise<void>;
}

export function startMcpServer(options: McpHttpOptions): Promise<RunningMcpServer> {
	const audit = options.audit ?? new AuditLog();
	const sessions = new Map<string, Session>();
	const server = http.createServer((req, res) => {
		void handle(req, res, options, audit, sessions).catch(err => {
			if (!res.headersSent) {
				json(res, 500, { error: err instanceof Error ? err.message : 'internal error' });
			} else {
				res.end();
			}
		});
	});
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port, options.hostBind, () => {
			const address = server.address();
			const port = address && typeof address !== 'string' ? address.port : options.port;
			const url = `http://${options.hostBind}:${port}/mcp`;
			resolve({
				url,
				port,
				audit,
				sessionCount: () => sessions.size,
				close: () => new Promise(done => server.close(() => done()))
			});
		});
	});
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, options: McpHttpOptions, audit: AuditLog, sessions: Map<string, Session>): Promise<void> {
	applyCors(req, res);
	if (req.method === 'OPTIONS') {
		res.writeHead(204);
		res.end();
		return;
	}
	const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
	if (options.mode === 'local' && !loopbackHost(req.headers.host)) {
		json(res, 403, { error: 'local mode rejects non-loopback hosts' });
		return;
	}
	if (req.method === 'GET' && url.pathname === '/health') {
		json(res, 200, { ok: true, service: 'devforge-mcp', mode: options.mode, sessions: sessions.size });
		return;
	}
	if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
		json(res, 200, protectedResource(options, boundUrl(req, options)));
		return;
	}
	if (url.pathname !== '/mcp') {
		json(res, 404, { error: 'not found' });
		return;
	}
	const decision = await authorizeRequest(options.auth, headerString(req.headers.authorization));
	if (!decision.ok) {
		res.setHeader('WWW-Authenticate', `Bearer realm="devforge", error="invalid_token", resource_metadata="${metadataUrl(req, options)}"`);
		json(res, decision.status, { error: decision.message });
		return;
	}
	if (req.method === 'GET') {
		stream(req, res);
		return;
	}
	if (req.method === 'DELETE') {
		const id = headerString(req.headers['mcp-session-id']);
		if (id) {
			sessions.delete(id);
		}
		res.writeHead(204);
		res.end();
		return;
	}
	if (req.method !== 'POST') {
		json(res, 405, { error: 'method not allowed' });
		return;
	}
	const message = await readJson(req);
	if (!message || typeof message !== 'object' || Array.isArray(message)) {
		json(res, 400, rpcError(null, -32600, 'invalid request'));
		return;
	}
	const rpc = message as { jsonrpc?: string; id?: number | string | null; method?: string; params?: unknown };
	if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
		json(res, 400, rpcError(rpc.id ?? null, -32600, 'invalid request'));
		return;
	}
	expireSessions(sessions);
	if (rpc.method === 'initialize') {
		const params = asRecord(rpc.params);
		const client = asRecord(params.clientInfo);
		const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : SUPPORTED_PROTOCOLS[0];
		const protocol = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
		const session: Session = { id: randomUUID(), client: typeof client.name === 'string' ? client.name : 'client', protocol, seen: Date.now() };
		sessions.set(session.id, session);
		res.setHeader('Mcp-Session-Id', session.id);
		json(res, 200, {
			jsonrpc: '2.0',
			id: rpc.id ?? null,
			result: {
				protocolVersion: protocol,
				capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
				serverInfo: SERVER_INFO,
				instructions: TOKEN_SAVING_INSTRUCTIONS
			}
		});
		return;
	}
	const session = requireSession(req, sessions, res);
	if (!session) {
		return;
	}
	session.seen = Date.now();
	if (rpc.id === undefined) {
		res.writeHead(202);
		res.end();
		return;
	}
	const result = await dispatchRpc(rpc.method, rpc.params, options, audit, session, decision.workspace, bearerToken(headerString(req.headers.authorization)));
	if ('error' in result) {
		json(res, 200, { jsonrpc: '2.0', id: rpc.id, error: result.error });
		return;
	}
	json(res, 200, { jsonrpc: '2.0', id: rpc.id, result: result.result });
}

async function dispatchRpc(method: string, params: unknown, options: McpHttpOptions, audit: AuditLog, session: Session, workspace: string | undefined, callerToken: string | undefined): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
	const groups = typeof options.groups === 'function' ? options.groups() : options.groups;
	if (method === 'ping') {
		return { result: {} };
	}
	if (method === 'tools/list') {
		return { result: { tools: listVisibleTools(groups).map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) } };
	}
	if (method === 'tools/call') {
		const body = asRecord(params);
		if (typeof body.name !== 'string') {
			return { error: { code: -32602, message: 'tool name is required' } };
		}
		const call: ToolCallResult = await dispatchTool({
			host: options.workspace,
			groups,
			audit,
			client: session.client,
			name: body.name,
			args: body.arguments ?? {},
			...(workspace ? { workspaceClaim: workspace } : {}),
			...(callerToken ? { callerToken } : {}),
			...(options.remote ? { remote: options.remote } : {})
		});
		return { result: { content: call.content, structuredContent: call.structuredContent, isError: call.isError } };
	}
	if (method === 'resources/list') {
		return {
			result: {
				resources: [
					{ uri: 'devforge://workspace/roots', name: 'Workspace roots', mimeType: 'application/json' },
					{ uri: 'devforge://workspace/diagnostics', name: 'Diagnostics', mimeType: 'application/json' },
					{ uri: 'devforge://session/audit', name: 'Audit log', mimeType: 'application/json' },
					{ uri: 'devforge://session/mode', name: 'Host mode', mimeType: 'application/json' }
				]
			}
		};
	}
	if (method === 'resources/read') {
		const uri = asRecord(params).uri;
		if (typeof uri !== 'string') {
			return { error: { code: -32602, message: 'uri is required' } };
		}
		const text = await readResource(uri, options, audit, workspace, callerToken);
		if (text === undefined) {
			return { error: { code: -32002, message: 'resource not found' } };
		}
		return { result: { contents: [{ uri, mimeType: 'application/json', text }] } };
	}
	return { error: { code: -32601, message: `method not found: ${method}` } };
}

async function readResource(uri: string, options: McpHttpOptions, audit: AuditLog, workspace: string | undefined, callerToken: string | undefined): Promise<string | undefined> {
	if (uri === 'devforge://session/mode') {
		return JSON.stringify({ mode: options.mode, projectsRoot: options.projectsRoot ?? null });
	}
	if (uri === 'devforge://session/audit') {
		return JSON.stringify({ entries: audit.recent(20) });
	}
	const groups = typeof options.groups === 'function' ? options.groups() : options.groups;
	if (uri === 'devforge://workspace/roots') {
		const call = await dispatchTool({ host: options.workspace, groups, audit, client: 'resource', name: 'devforge_workspace_roots', args: {}, ...(workspace ? { workspaceClaim: workspace } : {}), ...(callerToken ? { callerToken } : {}), ...(options.remote ? { remote: options.remote } : {}) });
		return call.content[0].text;
	}
	if (uri === 'devforge://workspace/diagnostics') {
		const call = await dispatchTool({ host: options.workspace, groups, audit, client: 'resource', name: 'devforge_diagnostics', args: {}, ...(workspace ? { workspaceClaim: workspace } : {}), ...(callerToken ? { callerToken } : {}), ...(options.remote ? { remote: options.remote } : {}) });
		return call.content[0].text;
	}
	return undefined;
}

function requireSession(req: http.IncomingMessage, sessions: Map<string, Session>, res: http.ServerResponse): Session | undefined {
	const id = headerString(req.headers['mcp-session-id']);
	const session = id ? sessions.get(id) : undefined;
	if (!session) {
		json(res, 404, rpcError(null, -32001, 'session not found'));
		return undefined;
	}
	return session;
}

function stream(req: http.IncomingMessage, res: http.ServerResponse): void {
	res.writeHead(200, {
		'content-type': 'text/event-stream',
		'cache-control': 'no-store',
		connection: 'keep-alive'
	});
	res.write(': devforge\n\n');
	const timer = setInterval(() => res.write(': ping\n\n'), 15_000);
	req.on('close', () => clearInterval(timer));
}

function protectedResource(options: McpHttpOptions, resource: string): unknown {
	return {
		resource,
		authorization_servers: options.mode === 'devspace' && options.auth.mode === 'devspace' ? [options.auth.issuer] : [],
		scopes_supported: options.auth.mode === 'devspace' ? [options.auth.scope] : ['devforge.session'],
		bearer_methods_supported: ['header']
	};
}

function metadataUrl(req: http.IncomingMessage, options: McpHttpOptions): string {
	return `${boundUrl(req, options).replace(/\/mcp$/, '')}/.well-known/oauth-protected-resource`;
}

function boundUrl(req: http.IncomingMessage, options: McpHttpOptions): string {
	if (options.publicBaseUrl) {
		return options.publicBaseUrl.replace(/\/$/, '') + '/mcp';
	}
	const host = headerString(req.headers.host) || `${options.hostBind}:${options.port}`;
	return `http://${host}/mcp`;
}

function applyCors(req: http.IncomingMessage, res: http.ServerResponse): void {
	const origin = headerString(req.headers.origin);
	const loopbackOrigin = new RegExp(`^https?://(${LOOPBACK_HOST.replace(/\./g, '\\.')}|localhost)(:\\d+)?$`, 'i');
	if (origin && loopbackOrigin.test(origin)) {
		res.setHeader('Access-Control-Allow-Origin', origin);
		res.setHeader('Vary', 'Origin');
	}
	res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version');
	res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id, www-authenticate');
	res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
}

function loopbackHost(host: string | undefined): boolean {
	if (!host) {
		return true;
	}
	const bare = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
	return bare === LOOPBACK_HOST || bare === 'localhost' || bare === '::1';
}

function expireSessions(sessions: Map<string, Session>): void {
	const cutoff = Date.now() - 30 * 60 * 1000;
	for (const [id, session] of sessions) {
		if (session.seen < cutoff) {
			sessions.delete(id);
		}
	}
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > 1_000_000) {
				reject(new Error('body too large'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
			} catch {
				resolve(undefined);
			}
		});
		req.on('error', reject);
	});
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
	const payload = JSON.stringify(body);
	res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(payload) });
	res.end(payload);
}

function rpcError(id: number | string | null, code: number, message: string): unknown {
	return { jsonrpc: '2.0', id, error: { code, message } };
}

function headerString(value: string | string[] | undefined): string | undefined {
	if (Array.isArray(value)) {
		return value[0];
	}
	return value;
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {};
	}
	return value as Record<string, unknown>;
}
