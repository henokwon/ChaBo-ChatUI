import { env } from "$env/dynamic/private";
import { env as envPublic } from "$env/dynamic/public";
import { ObjectId } from "mongodb";
import type { User } from "$lib/types/User";
import { sha256 } from "$lib/utils/sha256";

/**
 * Server-side client for the ChaBo management service's human sign-in API.
 *
 * The management service scopes its session cookie to its own path prefix, so the browser never
 * sends it to ChatUI. ChatUI therefore performs the email-code exchange itself and keeps the
 * session token in its own HttpOnly cookie; the token never reaches page scripts.
 */

/** Cookie name the management service uses for human sessions. */
const UPSTREAM_SESSION_COOKIE = "__Secure-chabo_session";
const SESSION_TOKEN = /^[a-f0-9]{64}$/;
const CHALLENGE_ID = /^[a-f0-9]{32}$/;
const SIGN_IN_CODE = /^[0-9]{8}$/;
const REQUEST_TIMEOUT_MS = 10_000;
/** How long a confirmed session is trusted before asking the management service again. */
const SESSION_CACHE_TTL_MS = 30_000;
const SESSION_CACHE_MAX_ENTRIES = 1_000;
/** The management service's absolute session lifetime. */
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

export interface ManagementUser {
	id: string;
	email: string;
	name: string;
	role: string;
	bot_ids: string[];
}

export interface ManagementSession {
	user: ManagementUser;
	csrf_token: string;
	expires_at: number;
}

export class ManagementAuthError extends Error {
	constructor(readonly status: number, readonly code: string) {
		super(code);
	}
}

export function managementAuthRequired(): boolean {
	return env.MANAGEMENT_AUTH_REQUIRED === "true";
}

export function managementSessionCookieName(): string {
	return `${env.COOKIE_NAME}-management`;
}

function apiUrl(): string {
	const url = env.MANAGEMENT_API_URL?.replace(/\/+$/, "");
	if (!url) throw new ManagementAuthError(503, "management_not_configured");
	return url;
}

function authOrigin(): string {
	const origin = env.MANAGEMENT_AUTH_ORIGIN || envPublic.PUBLIC_ORIGIN;
	if (!origin || !URL.canParse(origin))
		throw new ManagementAuthError(503, "management_not_configured");
	return new URL(origin).origin;
}

export async function callManagement(
	path: string,
	{
		method = "GET",
		body,
		binary,
		token,
		csrf,
		timeoutMs = REQUEST_TIMEOUT_MS,
	}: {
		method?: string;
		body?: unknown;
		binary?: { bytes: Uint8Array; type: string };
		token?: string;
		csrf?: string;
		timeoutMs?: number;
	} = {}
): Promise<{ data: unknown; response: Response }> {
	const headers: Record<string, string> = { accept: "application/json" };
	if (token) headers.cookie = `${UPSTREAM_SESSION_COOKIE}=${token}`;
	if (method !== "GET") {
		// The management service only accepts writes carrying the configured browser origin.
		headers.origin = authOrigin();
		headers["content-type"] = binary?.type ?? "application/json";
	}
	if (csrf) headers["x-csrf-token"] = csrf;

	let response: Response;
	try {
		response = await fetch(apiUrl() + path, {
			method,
			headers,
			body: binary ? binary.bytes : body === undefined ? undefined : JSON.stringify(body),
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		if (error instanceof ManagementAuthError) throw error;
		throw new ManagementAuthError(503, "management_unavailable");
	}

	const text = await response.text();
	let data: unknown = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = null;
	}
	if (!response.ok) {
		const code = (data as { error?: { code?: unknown } } | null)?.error?.code;
		throw new ManagementAuthError(
			response.status >= 500 ? 503 : response.status,
			typeof code === "string" ? code : "request_rejected"
		);
	}
	return { data, response };
}

function parseSession(data: unknown): ManagementSession {
	const value = data as Partial<ManagementSession> | null;
	const user = value?.user as Partial<ManagementUser> | undefined;
	if (
		!user ||
		typeof user.id !== "string" ||
		typeof user.email !== "string" ||
		typeof value?.csrf_token !== "string"
	) {
		throw new ManagementAuthError(503, "invalid_management_response");
	}
	return {
		user: {
			id: user.id,
			email: user.email,
			name: typeof user.name === "string" ? user.name : user.email,
			role: typeof user.role === "string" ? user.role : "",
			bot_ids: Array.isArray(user.bot_ids)
				? user.bot_ids.filter((id): id is string => typeof id === "string")
				: [],
		},
		csrf_token: value.csrf_token,
		expires_at: typeof value.expires_at === "number" ? value.expires_at : 0,
	};
}

/** Reads the upstream session token from the management service's `Set-Cookie` headers. */
export function extractSessionToken(setCookieHeaders: string[]): string | null {
	for (const header of setCookieHeaders) {
		const [pair] = header.split(";");
		const separator = pair.indexOf("=");
		if (separator === -1 || pair.slice(0, separator).trim() !== UPSTREAM_SESSION_COOKIE) continue;
		const token = pair.slice(separator + 1).trim();
		return SESSION_TOKEN.test(token) ? token : null;
	}
	return null;
}

export function isValidEmail(value: unknown): value is string {
	return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value);
}

export async function requestSignInCode(
	email: string,
	password?: string
): Promise<{ challenge_id: string; message: string; expires_in: number }> {
	if (!isValidEmail(email)) throw new ManagementAuthError(400, "invalid_request");
	if (password !== undefined && (typeof password !== "string" || password.length > 512)) {
		throw new ManagementAuthError(400, "invalid_request");
	}
	const { data } = await callManagement("/v1/auth/request-code", {
		method: "POST",
		body: { email, ...(password ? { password } : {}) },
	});
	const value = data as { challenge_id?: unknown; message?: unknown; expires_in?: unknown } | null;
	if (typeof value?.challenge_id !== "string" || !CHALLENGE_ID.test(value.challenge_id)) {
		throw new ManagementAuthError(503, "invalid_management_response");
	}
	return {
		challenge_id: value.challenge_id,
		message: typeof value.message === "string" ? value.message : "",
		expires_in: typeof value.expires_in === "number" ? value.expires_in : 600,
	};
}

export async function verifySignInCode(
	challengeId: unknown,
	code: unknown
): Promise<{ token: string; session: ManagementSession }> {
	if (
		typeof challengeId !== "string" ||
		!CHALLENGE_ID.test(challengeId) ||
		typeof code !== "string" ||
		!SIGN_IN_CODE.test(code)
	) {
		throw new ManagementAuthError(400, "invalid_request");
	}
	const { data, response } = await callManagement("/v1/auth/verify-code", {
		method: "POST",
		body: { challenge_id: challengeId, code },
	});
	const token = extractSessionToken(response.headers.getSetCookie());
	if (!token) throw new ManagementAuthError(503, "invalid_management_response");
	const session = parseSession(data);
	await rememberSession(token, session);
	return { token, session };
}

const sessionCache = new Map<string, { session: ManagementSession; expiresAt: number }>();

async function cacheKey(token: string) {
	return sha256(token);
}

async function rememberSession(token: string, session: ManagementSession) {
	if (sessionCache.size >= SESSION_CACHE_MAX_ENTRIES) {
		const oldest = sessionCache.keys().next().value;
		if (oldest !== undefined) sessionCache.delete(oldest);
	}
	sessionCache.set(await cacheKey(token), {
		session,
		expiresAt: Date.now() + SESSION_CACHE_TTL_MS,
	});
}

/**
 * Returns the signed-in management session, or `null` when the token is missing, malformed,
 * expired or revoked. Throws when the management service cannot answer, so callers fail closed.
 */
export async function getManagementSession(
	token: string | undefined,
	{ fresh = false }: { fresh?: boolean } = {}
): Promise<ManagementSession | null> {
	if (!token || !SESSION_TOKEN.test(token)) return null;
	const key = await cacheKey(token);
	const cached = sessionCache.get(key);
	if (!fresh && cached && cached.expiresAt > Date.now()) return cached.session;
	sessionCache.delete(key);

	try {
		const { data } = await callManagement("/v1/me", { token });
		const session = parseSession(data);
		await rememberSession(token, session);
		return session;
	} catch (error) {
		if (error instanceof ManagementAuthError && (error.status === 401 || error.status === 403)) {
			return null;
		}
		throw error;
	}
}

export async function signOutManagementSession(token: string | undefined): Promise<void> {
	if (!token || !SESSION_TOKEN.test(token)) return;
	sessionCache.delete(await cacheKey(token));
	const session = await getManagementSession(token, { fresh: true });
	sessionCache.delete(await cacheKey(token));
	if (!session) return;
	await callManagement("/v1/auth/logout", { method: "POST", token, csrf: session.csrf_token });
}

/** ChatUI user for a management identity, so conversations are kept per person, not per browser. */
export async function chatUserFor(user: ManagementUser): Promise<User & { logoutDisabled: false }> {
	const id = await sha256(`management:${user.id}`);
	const now = new Date();
	return {
		_id: new ObjectId(id.slice(0, 24)),
		name: user.name,
		email: user.email,
		hfUserId: `management:${user.id}`,
		avatarUrl: undefined,
		createdAt: now,
		updatedAt: now,
		logoutDisabled: false,
	};
}

/**
 * Paths reachable without a management session. The managed document chat (`/managed`) signs in
 * against the management service itself in the browser, so it stays outside this gate.
 */
export function isPublicPath(pathname: string, base: string): boolean {
	const publicPrefixes = [`${base}/signin`, `${base}/admin`, `${base}/managed`];
	const publicPaths = [
		`${base}/healthcheck`,
		`${base}/manifest.json`,
		`${base}/cookie-check`,
		`${base}/privacy`,
	];
	return (
		publicPaths.includes(pathname) ||
		publicPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
	);
}

/**
 * Read-only paths of a shared conversation, which anyone with the link may open.
 * Share ids are 7-character nanoids; private conversation ids are 24-character ObjectIds.
 */
export function isSharedConversationPath(pathname: string, method: string, base: string): boolean {
	if (method !== "GET" && method !== "HEAD") return false;
	const path = base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
	if (base && path === pathname) return false;
	return (
		/^\/r\/[A-Za-z0-9_-]{7}$/.test(path) ||
		/^\/conversation\/[A-Za-z0-9_-]{7}(\/__data\.json|\/output\/[a-f0-9]{64})?$/.test(path)
	);
}

/** Only same-app relative paths are accepted as post-sign-in destinations. */
export function safeNextPath(next: string | null, base: string): string {
	const fallback = `${base}/`;
	if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
		return fallback;
	}
	if (base && next !== base && !next.startsWith(`${base}/`)) return fallback;
	if (
		next === `${base}/signin` ||
		next.startsWith(`${base}/signin/`) ||
		next.startsWith(`${base}/signin?`)
	) {
		return fallback;
	}
	return next;
}
