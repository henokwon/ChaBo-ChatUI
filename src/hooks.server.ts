import { env } from "$env/dynamic/private";
import { env as envPublic } from "$env/dynamic/public";
import { redirect, type Handle, type HandleServerError } from "@sveltejs/kit";
import { collections } from "$lib/server/database";
import { base } from "$app/paths";
import { authCondition, findUser, refreshSessionCookie, requiresUser } from "$lib/server/auth";
import {
	chatUserFor,
	getManagementSession,
	isPublicPath,
	isSharedConversationPath,
	managementAuthRequired,
	managementSessionCookieName,
} from "$lib/server/managementAuth";
import { ERROR_MESSAGES } from "$lib/stores/errors";
import { sha256 } from "$lib/utils/sha256";
import { addWeeks } from "date-fns";
import { checkAndRunMigrations } from "$lib/migrations/migrations";
import { building } from "$app/environment";
import { logger } from "$lib/server/logger";
import { AbortedGenerations } from "$lib/server/abortedGenerations";
import { MetricsServer } from "$lib/server/metrics";
import { initExitHandler } from "$lib/server/exitHandler";
import { ObjectId } from "mongodb";
import { refreshAssistantsCounts } from "$lib/jobs/refresh-assistants-counts";
import { refreshConversationStats } from "$lib/jobs/refresh-conversation-stats";

// TODO: move this code on a started server hook, instead of using a "building" flag
if (!building) {
	// Set HF_TOKEN as a process variable for Transformers.JS to see it
	process.env.HF_TOKEN ??= env.HF_TOKEN;

	logger.info("Starting server...");
	initExitHandler();

	await checkAndRunMigrations();
	if (env.ENABLE_ASSISTANTS) {
		refreshAssistantsCounts();
	}
	refreshConversationStats();

	// Init metrics server
	MetricsServer.getInstance();

	// Init AbortedGenerations refresh process
	AbortedGenerations.getInstance();
}

export const handleError: HandleServerError = async ({ error, event, status, message }) => {
	// handle 404

	if (building) {
		throw error;
	}

	if (event.route.id === null) {
		return {
			message: `Page ${event.url.pathname} not found`,
		};
	}

	const errorId = crypto.randomUUID();

	logger.error({
		locals: event.locals,
		url: event.request.url,
		params: event.params,
		request: event.request,
		message,
		error,
		errorMessage: error instanceof Error ? error.message : String(error),
		errorStack: error instanceof Error ? error.stack : undefined,
		errorId,
		status,
	});

	return {
		message: "An error occurred",
		errorId,
	};
};

export const handle: Handle = async ({ event, resolve }) => {
	logger.debug({
		locals: event.locals,
		url: event.url.pathname,
		params: event.params,
		request: event.request,
	});

	if (event.url.pathname.startsWith(`${base}/api/`) && env.EXPOSE_API !== "true") {
		return new Response("API is disabled", { status: 403 });
	}

	function errorResponse(status: number, message: string) {
		// Always answer with JSON carrying both keys: every caller of these endpoints is a fetch
		// client, and they are split between reading `.error` and reading `.message`. Sending only
		// one of them (or a plain-text body, which the multipart send in `messageUpdates.ts` gets)
		// makes the client fall back to the generic "Oops, something went wrong." and hides the
		// actual reason from the user.
		return new Response(JSON.stringify({ error: message, message }), {
			status,
			headers: {
				"content-type": "application/json",
			},
		});
	}

	if (event.url.pathname.startsWith(`${base}/admin/`) || event.url.pathname === `${base}/admin`) {
		const ADMIN_SECRET = env.ADMIN_API_SECRET || env.PARQUET_EXPORT_SECRET;

		if (!ADMIN_SECRET) {
			return errorResponse(500, "Admin API is not configured");
		}

		if (event.request.headers.get("Authorization") !== `Bearer ${ADMIN_SECRET}`) {
			return errorResponse(401, "Unauthorized");
		}
	}

	const token = event.cookies.get(env.COOKIE_NAME);

	// if the trusted email header is set we use it to get the user email
	const email = env.TRUSTED_EMAIL_HEADER
		? event.request.headers.get(env.TRUSTED_EMAIL_HEADER)
		: null;

	let secretSessionId: string | null = null;
	let sessionId: string | null = null;

	if (email) {
		secretSessionId = sessionId = await sha256(email);

		event.locals.user = {
			// generate id based on email
			_id: new ObjectId(sessionId.slice(0, 24)),
			name: email,
			email,
			createdAt: new Date(),
			updatedAt: new Date(),
			hfUserId: email,
			avatarUrl: "",
			logoutDisabled: true,
		};
	} else if (token) {
		secretSessionId = token;
		sessionId = await sha256(token);

		const user = await findUser(sessionId);

		if (user) {
			event.locals.user = user;
		}
	} else if (event.url.pathname.startsWith(`${base}/api/`) && env.USE_HF_TOKEN_IN_API === "true") {
		// if the request goes to the API and no user is available in the header
		// check if a bearer token is available in the Authorization header

		const authorization = event.request.headers.get("Authorization");

		if (authorization && authorization.startsWith("Bearer ")) {
			const token = authorization.slice(7);

			const hash = await sha256(token);

			sessionId = secretSessionId = hash;

			// check if the hash is in the DB and get the user
			// else check against https://huggingface.co/api/whoami-v2

			const cacheHit = await collections.tokenCaches.findOne({ tokenHash: hash });

			if (cacheHit) {
				const user = await collections.users.findOne({ hfUserId: cacheHit.userId });

				if (!user) {
					return errorResponse(500, "User not found");
				}

				event.locals.user = user;
			} else {
				const response = await fetch("https://huggingface.co/api/whoami-v2", {
					headers: {
						Authorization: `Bearer ${token}`,
					},
				});

				if (!response.ok) {
					return errorResponse(401, "Unauthorized");
				}

				const data = await response.json();
				const user = await collections.users.findOne({ hfUserId: data.id });

				if (!user) {
					return errorResponse(500, "User not found");
				}

				await collections.tokenCaches.insertOne({
					tokenHash: hash,
					userId: data.id,
					createdAt: new Date(),
					updatedAt: new Date(),
				});

				event.locals.user = user;
			}
		}
	}

	const isSharedView = isSharedConversationPath(event.url.pathname, event.request.method, base);

	if (managementAuthRequired() && isSharedView) {
		// Anyone with the link may read it; a signed-in visitor still gets their own account.
		try {
			const managementSession = await getManagementSession(
				event.cookies.get(managementSessionCookieName())
			);
			if (managementSession) {
				event.locals.user = await chatUserFor(managementSession.user);
				event.locals.managementUser = managementSession.user;
			}
		} catch (err) {
			logger.error(err, "Management sign-in service unavailable");
		}
	} else if (managementAuthRequired() && !isPublicPath(event.url.pathname, base)) {
		const isNavigation =
			event.isDataRequest ||
			(event.request.method === "GET" &&
				!!event.request.headers.get("accept")?.includes("text/html"));
		const signInPath = (reason?: string) => {
			const query = new URLSearchParams({ next: event.url.pathname + event.url.search });
			if (reason) query.set("reason", reason);
			return `${base}/signin?${query}`;
		};

		let managementSession;
		try {
			managementSession = await getManagementSession(
				event.cookies.get(managementSessionCookieName())
			);
		} catch (err) {
			logger.error(err, "Management sign-in service unavailable");
			if (isNavigation) redirect(303, signInPath("unavailable"));
			return errorResponse(503, "The sign-in service is unavailable. Try again shortly.");
		}

		if (!managementSession) {
			if (isNavigation) redirect(303, signInPath());
			return errorResponse(401, "Sign in to continue.");
		}
		event.locals.user = await chatUserFor(managementSession.user);
		event.locals.managementUser = managementSession.user;
	}

	if (!sessionId || !secretSessionId) {
		secretSessionId = crypto.randomUUID();
		sessionId = await sha256(secretSessionId);

		if (await collections.sessions.findOne({ sessionId })) {
			return errorResponse(500, "Session ID collision");
		}
	}

	event.locals.sessionId = sessionId;

	// Write the session cookie on POSTs *and* on HTML document requests. Only writing it on POST
	// means the first write is the POST that a blocked request never reaches: `errorResponse`
	// returns without going through `resolve`, so SvelteKit never attaches the pending
	// `Set-Cookie` and the session can never bootstrap. Gating on `accept: text/html` keeps the
	// header off static asset responses.
	if (
		event.request.method === "POST" ||
		event.request.headers.get("accept")?.includes("text/html")
	) {
		refreshSessionCookie(event.cookies, secretSessionId);

		// Keep the DB session's `expiresAt` (what the Mongo TTL index actually deletes on) in
		// step with the cookie above for non-POST requests too — otherwise a browse-only user
		// whose cookie keeps rolling forward on every GET still has their DB session silently
		// reaped after 2 weeks, logging them out with no warning. POST gets its own refresh
		// below, after CSRF checks, so it isn't extended by a rejected cross-origin POST.
		if (event.request.method !== "POST") {
			await collections.sessions.updateOne(
				{ sessionId },
				{ $set: { updatedAt: new Date(), expiresAt: addWeeks(new Date(), 2) } }
			);
		}
	}

	// CSRF protection
	const requestContentType = event.request.headers.get("content-type")?.split(";")[0] ?? "";
	/** https://developer.mozilla.org/en-US/docs/Web/HTML/Element/form#attr-enctype */
	const nativeFormContentTypes = [
		"multipart/form-data",
		"application/x-www-form-urlencoded",
		"text/plain",
	];

	if (event.request.method === "POST") {
		if (nativeFormContentTypes.includes(requestContentType)) {
			const origin = event.request.headers.get("origin");

			if (!origin) {
				return errorResponse(403, "Non-JSON form requests need to have an origin");
			}

			const validOrigins = [
				new URL(event.request.url).host,
				...(envPublic.PUBLIC_ORIGIN ? [new URL(envPublic.PUBLIC_ORIGIN).host] : []),
			];

			if (!validOrigins.includes(new URL(origin).host)) {
				return errorResponse(403, "Invalid referer for POST request");
			}
		}
	}

	if (event.request.method === "POST") {
		await collections.sessions.updateOne(
			{ sessionId },
			{ $set: { updatedAt: new Date(), expiresAt: addWeeks(new Date(), 2) } }
		);
	}

	if (
		!event.url.pathname.startsWith(`${base}/login`) &&
		!event.url.pathname.startsWith(`${base}/signin/`) &&
		event.url.pathname !== `${base}/logout` &&
		!event.url.pathname.startsWith(`${base}/admin`) &&
		!event.url.pathname.startsWith(`${base}/settings`) &&
		!["GET", "OPTIONS", "HEAD"].includes(event.request.method)
	) {
		if (
			!event.locals.user &&
			requiresUser &&
			!((env.MESSAGES_BEFORE_LOGIN ? parseInt(env.MESSAGES_BEFORE_LOGIN) : 0) > 0)
		) {
			return errorResponse(401, ERROR_MESSAGES.authOnly);
		}

		// if login is not required and the call is not from /settings and we display the ethics modal with PUBLIC_APP_DISCLAIMER
		//  we check if the user has accepted the ethics modal first.
		// If login is required, `ethicsModalAcceptedAt` is already true at this point, so do not pass this condition. This saves a DB call.
		if (
			!requiresUser &&
			!event.url.pathname.startsWith(`${base}/settings`) &&
			envPublic.PUBLIC_APP_DISCLAIMER === "1"
		) {
			// Settings belong to the signed-in user when there is one (management sign-in), else the session.
			const hasAcceptedEthicsModal = await collections.settings.countDocuments({
				...authCondition(event.locals),
				ethicsModalAcceptedAt: { $exists: true },
			});

			if (!hasAcceptedEthicsModal) {
				return errorResponse(405, "You need to accept the welcome modal first");
			}
		}
	}

	let replaced = false;

	const response = await resolve(event, {
		transformPageChunk: (chunk) => {
			// For some reason, Sveltekit doesn't let us load env variables from .env in the app.html template
			if (replaced || !chunk.html.includes("%gaId%")) {
				return chunk.html;
			}
			replaced = true;

			return chunk.html.replace("%gaId%", envPublic.PUBLIC_GOOGLE_ANALYTICS_ID);
		},
	});

	// Add CSP header to disallow framing if ALLOW_IFRAME is not "true"
	if (env.ALLOW_IFRAME !== "true") {
		response.headers.append("Content-Security-Policy", "frame-ancestors 'none';");
	}

	return response;
};
