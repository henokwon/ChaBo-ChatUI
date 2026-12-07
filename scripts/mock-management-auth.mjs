#!/usr/bin/env node
/**
 * Local stand-in for the ChaBo management service's human sign-in API, for development only.
 * Codes are printed to this terminal instead of being emailed. Every email address can sign in.
 *
 *   node scripts/mock-management-auth.mjs
 *
 * MOCK_MANAGEMENT_PORT (8090), MOCK_MANAGEMENT_PREFIX (/management),
 * MOCK_MANAGEMENT_ORIGIN (http://127.0.0.1:5173), MOCK_MANAGEMENT_ROLE (editor) and
 * MOCK_MANAGEMENT_BOT_IDS (chabo, comma-separated).
 *
 * Speech recognition is simulated too: a valid 16 kHz mono PCM16 WAV upload returns
 * MOCK_TRANSCRIPT_EN or MOCK_TRANSCRIPT_RW, whatever was said.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.env.MOCK_MANAGEMENT_PORT ?? 8090);
const prefix = (process.env.MOCK_MANAGEMENT_PREFIX ?? "/management").replace(/\/+$/, "");
const allowedOrigin = process.env.MOCK_MANAGEMENT_ORIGIN ?? "http://127.0.0.1:5173";
const role = process.env.MOCK_MANAGEMENT_ROLE ?? "editor";
const botIds = (process.env.MOCK_MANAGEMENT_BOT_IDS ?? "chabo")
	.split(",")
	.map((id) => id.trim())
	.filter(Boolean);
const transcripts = {
	en: process.env.MOCK_TRANSCRIPT_EN ?? "What is ChaBo?",
	rw: process.env.MOCK_TRANSCRIPT_RW ?? "ChaBo ni iki?",
};
const COOKIE = "__Secure-chabo_session";

const challenges = new Map();
const sessions = new Map();

const hash = (value) => createHash("sha256").update(value).digest("hex");
const csrfFor = (token) => hash(`csrf:${token}`);

function send(res, status, body, headers = {}) {
	res.writeHead(status, {
		"content-type": "application/json",
		"cache-control": "no-store",
		...headers,
	});
	res.end(body === undefined ? "" : JSON.stringify(body));
}

const fail = (res, status, code, message) => send(res, status, { error: { code, message } });

function userFor(email) {
	return {
		id: hash(`user:${email}`).slice(0, 32),
		email,
		name: email.split("@")[0],
		role,
		bot_ids: botIds,
	};
}

async function readBytes(req, limit) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw new Error("too_large");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

/** Seconds of audio in a 16 kHz mono PCM16 WAV, or null when the format is not accepted. */
function wavSeconds(bytes) {
	if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF") return null;
	if (bytes.toString("latin1", 8, 16) !== "WAVEfmt ") return null;
	if (bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1) return null;
	if (bytes.readUInt32LE(24) !== 16000 || bytes.readUInt16LE(34) !== 16) return null;
	if (bytes.toString("latin1", 36, 40) !== "data") return null;
	return bytes.readUInt32LE(40) / 32000;
}

function currentSession(req) {
	const token = (req.headers.cookie ?? "")
		.split(";")
		.map((part) => part.trim().split("="))
		.find(([name]) => name === COOKIE)?.[1];
	const session = token && sessions.get(hash(token));
	if (!session || session.expiresAt < Date.now() || session.lastSeen < Date.now() - 1_800_000) {
		return null;
	}
	session.lastSeen = Date.now();
	return { token, ...session };
}

async function readJson(req) {
	let raw = "";
	for await (const chunk of req) {
		raw += chunk;
		if (raw.length > 16_384) throw new Error("too_large");
	}
	return JSON.parse(raw || "{}");
}

const server = createServer(async (req, res) => {
	const path = new URL(req.url, "http://mock").pathname;
	if (!path.startsWith(`${prefix}/v1/`)) return fail(res, 404, "not_found", "Resource not found.");
	const route = path.slice(prefix.length);

	if (req.method === "POST" && req.headers.origin !== allowedOrigin) {
		return fail(res, 403, "origin_denied", "Request origin is not allowed.");
	}

	try {
		if (route === "/v1/auth/request-code" && req.method === "POST") {
			const { email } = await readJson(req);
			if (typeof email !== "string" || !email.includes("@")) {
				return fail(res, 400, "invalid_request", "Supply a valid email.");
			}
			const id = randomBytes(16).toString("hex");
			const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
			challenges.set(id, {
				email: email.toLowerCase(),
				code,
				expiresAt: Date.now() + 600_000,
				attempts: 0,
			});
			console.log(`[mock-management] sign-in code for ${email}: ${code}`);
			return send(res, 202, {
				challenge_id: id,
				message: "If this request is eligible, a code will be emailed.",
				expires_in: 600,
			});
		}

		if (route === "/v1/auth/verify-code" && req.method === "POST") {
			const { challenge_id: id, code } = await readJson(req);
			if (!/^[a-f0-9]{32}$/.test(id ?? "") || !/^[0-9]{8}$/.test(code ?? "")) {
				return fail(res, 400, "invalid_request", "Supply a challenge_id and eight-digit code.");
			}
			const challenge = challenges.get(id);
			if (challenge) challenge.attempts += 1;
			if (
				!challenge ||
				challenge.expiresAt < Date.now() ||
				challenge.attempts > 5 ||
				challenge.code !== code
			) {
				return fail(res, 401, "invalid_code", "Invalid or expired sign-in code.");
			}
			challenges.delete(id);
			const token = randomBytes(32).toString("hex");
			const session = {
				user: userFor(challenge.email),
				expiresAt: Date.now() + 28_800_000,
				lastSeen: Date.now(),
			};
			sessions.set(hash(token), session);
			console.log(`[mock-management] ${challenge.email} signed in`);
			return send(
				res,
				200,
				{
					user: session.user,
					csrf_token: csrfFor(token),
					expires_at: Math.floor(session.expiresAt / 1000),
					idle_timeout_seconds: 1800,
				},
				{
					"set-cookie": `${COOKIE}=${token}; Path=${
						prefix || "/"
					}; Max-Age=28800; Secure; HttpOnly; SameSite=Strict`,
				}
			);
		}

		const session = currentSession(req);
		if (!session) return fail(res, 401, "unauthorized", "Sign in to continue.");

		if (route === "/v1/me" && req.method === "GET") {
			return send(res, 200, {
				user: session.user,
				csrf_token: csrfFor(session.token),
				expires_at: Math.floor(session.expiresAt / 1000),
				idle_timeout_seconds: 1800,
			});
		}

		if (route === "/v1/auth/logout" && req.method === "POST") {
			if (req.headers["x-csrf-token"] !== csrfFor(session.token)) {
				return fail(res, 403, "csrf_failed", "A valid CSRF token is required.");
			}
			sessions.delete(hash(session.token));
			console.log(`[mock-management] ${session.user.email} signed out`);
			res.writeHead(204, {
				"set-cookie": `${COOKIE}=; Path=${
					prefix || "/"
				}; Max-Age=0; Secure; HttpOnly; SameSite=Strict`,
			});
			return res.end();
		}

		const recognition = route.match(/^\/v1\/bots\/([^/]+)\/audio\/transcriptions(\/kinyarwanda)?$/);
		if (recognition && req.method === "POST") {
			if (req.headers["x-csrf-token"] !== csrfFor(session.token)) {
				return fail(res, 403, "csrf_failed", "A valid CSRF token is required.");
			}
			if (!["editor", "administrator", "super_admin"].includes(session.user.role)) {
				return fail(res, 403, "forbidden", "Editor role required.");
			}
			if (session.user.role !== "super_admin" && !session.user.bot_ids.includes(recognition[1])) {
				return fail(res, 404, "not_found", "Resource not found.");
			}
			if (req.headers["content-type"] !== "audio/wav") {
				return fail(res, 400, "invalid_request", "Send raw audio/wav.");
			}
			let audio;
			try {
				audio = await readBytes(req, 1_048_576);
			} catch {
				return fail(res, 413, "payload_too_large", "Audio exceeds 1 MiB.");
			}
			const language = recognition[2] ? "rw" : "en";
			const seconds = wavSeconds(audio);
			if (seconds === null)
				return fail(res, 400, "unsupported_audio", "Use 16 kHz mono PCM16 WAV.");
			if (seconds < 0.1 || seconds > (language === "rw" ? 15 : 30)) {
				return fail(res, 413, "audio_too_long", "Audio duration is outside the limit.");
			}
			const text = transcripts[language];
			console.log(
				`[mock-management] ${session.user.email} transcribed ${seconds.toFixed(1)} s (${language})`
			);
			return send(res, 200, {
				text,
				language,
				duration_ms: Math.round(seconds * 1000),
				audio_sha256: hash(audio),
				model: "mock",
				revision: "mock",
				runtime_revision: "mock",
				segments: [{ text, start_ms: 0, end_ms: Math.round(seconds * 1000) }],
			});
		}

		return fail(res, 404, "not_found", "Resource not found.");
	} catch {
		return fail(res, 400, "invalid_request", "Invalid JSON body.");
	}
});

server.listen(port, "127.0.0.1", () => {
	console.log(
		`[mock-management] listening on http://127.0.0.1:${port}${prefix} (origin ${allowedOrigin})`
	);
});
