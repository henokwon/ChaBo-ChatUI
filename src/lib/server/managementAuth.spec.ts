import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "$env/dynamic/private";
import {
	ManagementAuthError,
	chatUserFor,
	extractSessionToken,
	getManagementSession,
	isPublicPath,
	isSharedConversationPath,
	requestSignInCode,
	safeNextPath,
	signOutManagementSession,
	verifySignInCode,
} from "./managementAuth";

const token = "a".repeat(64);
const challenge = "b".repeat(32);
const session = {
	user: {
		id: "c".repeat(32),
		email: "ada@example.test",
		name: "Ada",
		role: "frontend",
		bot_ids: ["chabo"],
	},
	csrf_token: "csrf-1",
	expires_at: 1_900_000_000,
};

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	Object.assign(env, {
		MANAGEMENT_API_URL: "http://management.internal/management/",
		MANAGEMENT_AUTH_ORIGIN: "https://chat.example.test",
	});
	fetchMock = vi.fn();
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("management sign-in client", () => {
	it("requests a code with the configured origin and no password when none is given", async () => {
		fetchMock.mockResolvedValue(jsonResponse(202, { challenge_id: challenge, expires_in: 600 }));

		await expect(requestSignInCode("ada@example.test")).resolves.toMatchObject({
			challenge_id: challenge,
		});

		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("http://management.internal/management/v1/auth/request-code");
		expect(init.headers.origin).toBe("https://chat.example.test");
		expect(JSON.parse(init.body)).toEqual({ email: "ada@example.test" });
	});

	it("rejects malformed input before contacting the service", async () => {
		await expect(requestSignInCode("not-an-email")).rejects.toMatchObject({ status: 400 });
		await expect(verifySignInCode(challenge, "1234")).rejects.toMatchObject({ status: 400 });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("keeps the upstream session token from Set-Cookie after verifying a code", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse(200, session, {
				"set-cookie": `__Secure-chabo_session=${token}; Path=/management; Secure; HttpOnly`,
			})
		);

		const result = await verifySignInCode(challenge, "12345678");

		expect(result.token).toBe(token);
		expect(result.session.user.email).toBe("ada@example.test");
	});

	it("passes the service's error code through", async () => {
		fetchMock.mockResolvedValue(jsonResponse(401, { error: { code: "invalid_code" } }));

		const error = await verifySignInCode(challenge, "12345678").catch((err) => err);

		expect(error).toBeInstanceOf(ManagementAuthError);
		expect(error).toMatchObject({ status: 401, code: "invalid_code" });
	});

	it("treats a rejected session as signed out but fails closed when the service is down", async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: { code: "unauthorized" } }));
		await expect(getManagementSession("d".repeat(64))).resolves.toBeNull();

		fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
		await expect(getManagementSession("e".repeat(64))).rejects.toMatchObject({ status: 503 });

		await expect(getManagementSession("not-a-token")).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("caches a confirmed session briefly", async () => {
		fetchMock.mockResolvedValue(jsonResponse(200, session));
		const fresh = "f".repeat(64);

		await getManagementSession(fresh);
		await getManagementSession(fresh);

		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("signs out with the session's CSRF token", async () => {
		fetchMock
			.mockResolvedValueOnce(jsonResponse(200, session))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));

		await signOutManagementSession("1".repeat(64));

		const [url, init] = fetchMock.mock.calls[1];
		expect(url).toBe("http://management.internal/management/v1/auth/logout");
		expect(init.headers["x-csrf-token"]).toBe("csrf-1");
		expect(init.headers.cookie).toBe(`__Secure-chabo_session=${"1".repeat(64)}`);
	});
});

describe("management sign-in helpers", () => {
	it("only accepts a well-formed upstream session cookie", () => {
		expect(extractSessionToken([`other=1`, `__Secure-chabo_session=${token}; Path=/`])).toBe(token);
		expect(extractSessionToken([`__Secure-chabo_session=short; Path=/`])).toBeNull();
		expect(extractSessionToken([])).toBeNull();
	});

	it("keeps post-sign-in redirects inside the app", () => {
		expect(safeNextPath("/conversation/1?x=1", "")).toBe("/conversation/1?x=1");
		expect(safeNextPath("//evil.example", "")).toBe("/");
		expect(safeNextPath("https://evil.example", "")).toBe("/");
		expect(safeNextPath("/other", "/chat")).toBe("/chat/");
		expect(safeNextPath("/chat/signin?next=/chat", "/chat")).toBe("/chat/");
		expect(safeNextPath(null, "/chat")).toBe("/chat/");
	});

	it("leaves only sign-in, health and legal pages public", () => {
		expect(isPublicPath("/chat/signin", "/chat")).toBe(true);
		expect(isPublicPath("/chat/signin/verify-code", "/chat")).toBe(true);
		expect(isPublicPath("/chat/healthcheck", "/chat")).toBe(true);
		expect(isPublicPath("/chat/managed", "/chat")).toBe(true);
		expect(isPublicPath("/chat/managedx", "/chat")).toBe(false);
		expect(isPublicPath("/chat/signinx", "/chat")).toBe(false);
		expect(isPublicPath("/chat/conversation", "/chat")).toBe(false);
		expect(isPublicPath("/chat/", "/chat")).toBe(false);
	});

	it("opens only read-only shared conversation paths", () => {
		const sha = "a".repeat(64);
		expect(isSharedConversationPath("/r/AbC_d-1", "GET", "")).toBe(true);
		expect(isSharedConversationPath("/conversation/AbC_d-1", "GET", "")).toBe(true);
		expect(isSharedConversationPath("/conversation/AbC_d-1/__data.json", "GET", "")).toBe(true);
		expect(isSharedConversationPath(`/conversation/AbC_d-1/output/${sha}`, "HEAD", "")).toBe(true);
		expect(isSharedConversationPath("/chat/conversation/AbC_d-1", "GET", "/chat")).toBe(true);

		expect(isSharedConversationPath("/conversation/AbC_d-1", "POST", "")).toBe(false);
		expect(isSharedConversationPath("/conversation/6b0910b3116e345e7c1c36a2", "GET", "")).toBe(
			false
		);
		expect(isSharedConversationPath("/conversation/AbC_d-1/share", "GET", "")).toBe(false);
		expect(isSharedConversationPath("/conversation/AbC_d-1", "GET", "/chat")).toBe(false);
	});

	it("gives each management account its own stable ChatUI identity", async () => {
		const first = await chatUserFor(session.user);
		const again = await chatUserFor(session.user);
		const other = await chatUserFor({ ...session.user, id: "9".repeat(32) });

		expect(first._id.equals(again._id)).toBe(true);
		expect(first._id.equals(other._id)).toBe(false);
		expect(first.email).toBe("ada@example.test");
	});
});
