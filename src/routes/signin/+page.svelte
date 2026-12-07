<script lang="ts">
	import { tick } from "svelte";
	import { base } from "$app/paths";
	import { env as envPublic } from "$env/dynamic/public";
	import Logo from "$lib/components/icons/Logo.svelte";

	export let data;

	let step: "email" | "code" = "email";
	let email = "";
	let password = "";
	let code = "";
	let challengeId = "";
	let busy = false;
	let notice = data.unavailable
		? "The sign-in service did not respond. Try again in a moment."
		: "Sign in with your ChaBo account to start chatting.";
	let errorMessage = "";
	let codeInput: HTMLInputElement;

	const errorMessages: Record<string, string> = {
		invalid_request: "Check the email address, or enter the eight-digit code from the email.",
		invalid_code:
			"That code is not valid or has expired. Check the latest email or request a new code.",
		rate_limited: "Too many requests. Wait a minute before requesting another code.",
		origin_denied:
			"This sign-in page is not allowed by the sign-in service. Contact your administrator.",
		management_not_configured:
			"Sign-in is not configured for this chat. Contact your administrator.",
	};

	function describe(status: number, code: string | undefined) {
		if (code && errorMessages[code]) return errorMessages[code];
		if (status === 401) return errorMessages.invalid_code;
		if (status === 429) return errorMessages.rate_limited;
		if (status === 0) return "The connection failed. Check your network and try again.";
		return "Sign-in is unavailable right now. Try again in a moment.";
	}

	async function post(path: string, body: Record<string, string>) {
		let response: Response;
		try {
			response = await fetch(`${base}/signin/${path}`, {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				body: JSON.stringify(body),
			});
		} catch {
			throw new Error(describe(0, undefined));
		}
		const result = await response.json().catch(() => null);
		if (!response.ok) throw new Error(describe(response.status, result?.error?.code));
		return result;
	}

	async function run(action: () => Promise<void>) {
		if (busy) return;
		busy = true;
		errorMessage = "";
		try {
			await action();
		} catch (err) {
			errorMessage = err instanceof Error ? err.message : describe(503, undefined);
		} finally {
			busy = false;
		}
	}

	const sendCode = () =>
		run(async () => {
			const result = await post("request-code", {
				email: email.trim(),
				...(password ? { password } : {}),
			});
			challengeId = result.challenge_id;
			password = "";
			code = "";
			step = "code";
			notice = `If ${email.trim()} can sign in, a code has been emailed. Enter its eight digits.`;
			await tick();
			codeInput?.focus();
		});

	const verify = () =>
		run(async () => {
			await post("verify-code", { challenge_id: challengeId, code: code.trim() });
			code = "";
			// A full load: layout stores such as settings are created once per page and would
			// otherwise keep the signed-out visitor's values.
			window.location.replace(data.next);
		});

	function startAgain() {
		step = "email";
		challengeId = "";
		code = "";
		errorMessage = "";
		notice = "Sign in with your ChaBo account to start chatting.";
	}
</script>

<svelte:head>
	<title>Sign in · {envPublic.PUBLIC_APP_NAME}</title>
</svelte:head>

<main class="flex min-h-full w-full items-center justify-center bg-app-bg p-6">
	<div
		class="w-full max-w-md overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-2xl dark:border-gray-800 dark:bg-gray-900"
	>
		<div
			class="from-primary-500/40 via-primary-500/10 to-primary-500/0 flex w-full flex-col items-center gap-3 bg-gradient-to-b px-6 pb-4 pt-9 text-center"
		>
			<h1 class="flex items-center text-2xl font-semibold text-gray-800 dark:text-gray-100">
				<Logo classNames="mr-1" />
				{envPublic.PUBLIC_APP_NAME}
			</h1>
			{#if envPublic.PUBLIC_APP_DESCRIPTION}
				<p class="text-balance text-base leading-snug text-gray-600 dark:text-gray-400">
					{envPublic.PUBLIC_APP_DESCRIPTION}
				</p>
			{/if}
		</div>

		<div class="flex flex-col gap-4 px-6 pb-8 pt-2">
			<p
				class="text-center text-sm text-gray-600 dark:text-gray-400"
				role="status"
				aria-live="polite"
			>
				{notice}
			</p>

			{#if step === "email"}
				<form class="flex flex-col gap-3" on:submit|preventDefault={sendCode}>
					<label class="flex flex-col gap-1 text-sm font-semibold text-gray-700 dark:text-gray-300">
						Email
						<input
							bind:value={email}
							type="email"
							name="email"
							autocomplete="email"
							required
							maxlength="254"
							disabled={busy}
							class="w-full rounded-lg border-2 border-gray-200 bg-gray-100 p-2 font-normal text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
						/>
					</label>
					<label class="flex flex-col gap-1 text-sm font-semibold text-gray-700 dark:text-gray-300">
						<span>
							Password
							<span class="font-normal text-gray-500 dark:text-gray-400">(only if you set one)</span
							>
						</span>
						<input
							bind:value={password}
							type="password"
							name="password"
							autocomplete="current-password"
							maxlength="512"
							disabled={busy}
							class="w-full rounded-lg border-2 border-gray-200 bg-gray-100 p-2 font-normal text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
						/>
					</label>
					<button
						type="submit"
						disabled={busy || !email.trim()}
						class="mt-1 flex w-full items-center justify-center whitespace-nowrap rounded-full bg-black px-5 py-2 text-base font-semibold text-gray-100 transition-colors hover:bg-gray-900 disabled:cursor-default disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-white"
					>
						{busy ? "Sending…" : "Send sign-in code"}
					</button>
				</form>
			{:else}
				<form class="flex flex-col gap-3" on:submit|preventDefault={verify}>
					<label class="flex flex-col gap-1 text-sm font-semibold text-gray-700 dark:text-gray-300">
						Sign-in code
						<input
							bind:this={codeInput}
							bind:value={code}
							type="text"
							name="code"
							inputmode="numeric"
							autocomplete="one-time-code"
							pattern={"[0-9]{8}"}
							maxlength="8"
							required
							disabled={busy}
							placeholder="8-digit code"
							class="w-full rounded-lg border-2 border-gray-200 bg-gray-100 p-2 text-center font-mono text-lg font-normal tracking-widest text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
						/>
					</label>
					<button
						type="submit"
						disabled={busy || code.trim().length !== 8}
						class="mt-1 flex w-full items-center justify-center whitespace-nowrap rounded-full bg-black px-5 py-2 text-base font-semibold text-gray-100 transition-colors hover:bg-gray-900 disabled:cursor-default disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-white"
					>
						{busy ? "Signing in…" : "Sign in"}
					</button>
					<button
						type="button"
						disabled={busy}
						on:click={startAgain}
						class="text-sm text-gray-500 underline-offset-2 hover:underline dark:text-gray-400"
					>
						Request a new code or use a different email
					</button>
				</form>
			{/if}

			{#if errorMessage}
				<p
					class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
					role="alert"
				>
					{errorMessage}
				</p>
			{/if}

			<a
				href="{base}/privacy"
				class="text-center text-xs text-gray-400 underline-offset-2 hover:underline dark:text-gray-500"
			>
				Privacy & Legal
			</a>
		</div>
	</div>
</main>
