<script lang="ts">
	import { createEventDispatcher, onDestroy } from "svelte";
	import { base } from "$app/paths";
	import CarbonMicrophone from "~icons/carbon/microphone";
	import CarbonStopFilledAlt from "~icons/carbon/stop-filled-alt";
	import CarbonClose from "~icons/carbon/close";
	import EosIconsLoading from "~icons/eos-icons/loading";
	import { Microphone } from "$lib/voice/microphone";
	import { voiceLanguage } from "$lib/voice/language";

	export let languages: { code: "en" | "rw"; maxSeconds: number }[];
	export let disabled = false;

	const dispatch = createEventDispatcher<{ transcript: string; error: string }>();
	const labels = { en: "English", rw: "Kinyarwanda (evaluation)" } as const;

	const mic = new Microphone();
	let state: "idle" | "starting" | "recording" | "transcribing" = "idle";
	let elapsed = 0;
	let timer: ReturnType<typeof setInterval> | undefined;
	const BAR_COUNT = 24;
	let bars: number[] = Array(BAR_COUNT).fill(0);
	let levelTimer: ReturnType<typeof setInterval> | undefined;

	$: language = languages.find((l) => l.code === $voiceLanguage) ?? languages[0];

	const messages: Record<string, string> = {
		microphone_unavailable: "Voice input needs a browser with microphone access over HTTPS.",
		NotAllowedError: "Microphone access was blocked. Allow it in your browser settings.",
		NotFoundError: "No microphone was found.",
		NotReadableError: "The microphone is in use by another application.",
		recording_too_short: "That recording was too short. Hold on a little longer.",
		empty: "No speech was recognised. Try again or type your question.",
		401: "Your session has expired. Sign in again.",
		403: "Your account can't use voice input for this assistant.",
		413: "The recording is too long.",
		429: "Speech recognition is busy. Try again in a few seconds.",
	};
	const fallback = "Speech recognition is unavailable right now. You can type your question.";

	function fail(reason: string) {
		dispatch("error", messages[reason] ?? fallback);
	}

	function clearTimer() {
		if (timer) clearInterval(timer);
		timer = undefined;
		if (levelTimer) clearInterval(levelTimer);
		levelTimer = undefined;
	}

	function format(seconds: number) {
		return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	}

	async function start() {
		if (state !== "idle" || disabled) return;
		dispatch("error", "");
		state = "starting";
		elapsed = 0;
		try {
			await mic.start(`${base}/voice/microphone-worklet.js`, language.maxSeconds, () => finish());
		} catch (err) {
			state = "idle";
			const reason = err instanceof Error ? (err.name !== "Error" ? err.name : err.message) : "";
			if (reason !== "recording_cancelled") fail(reason);
			return;
		}
		state = "recording";
		const startedAt = Date.now();
		timer = setInterval(() => {
			elapsed = Math.min(language.maxSeconds, Math.floor((Date.now() - startedAt) / 1000));
		}, 250);
		bars = Array(BAR_COUNT).fill(0);
		levelTimer = setInterval(() => {
			bars = [...bars.slice(1), mic.readLevel()];
		}, 60);
	}

	async function finish() {
		if (state !== "recording") return;
		clearTimer();
		state = "transcribing";
		try {
			const wav = await mic.stop();
			const response = await fetch(`${base}/voice/transcribe?language=${language.code}`, {
				method: "POST",
				headers: { "content-type": "audio/wav", accept: "application/json" },
				body: wav,
				credentials: "same-origin",
			});
			if (!response.ok) return fail(String(response.status));
			const { text } = (await response.json()) as { text?: unknown };
			if (typeof text !== "string" || !text.trim()) return fail("empty");
			dispatch("transcript", text.trim());
		} catch (err) {
			fail(err instanceof Error ? err.message : "");
		} finally {
			state = "idle";
		}
	}

	async function cancel() {
		clearTimer();
		await mic.cancel();
		state = "idle";
	}

	function cycleLanguage() {
		const index = languages.findIndex((l) => l.code === language.code);
		$voiceLanguage = languages[(index + 1) % languages.length].code;
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === "Escape" && state === "recording") cancel();
	}

	onDestroy(() => {
		clearTimer();
		mic.cancel();
	});
</script>

<svelte:window on:keydown={onKeydown} />

{#if state === "recording"}
	<div class="my-1 flex h-[2.4rem] items-center gap-1 self-end">
		<span class="mr-1 flex h-6 items-center gap-0.5" aria-hidden="true">
			{#each bars as level, i}
				<span
					class="w-0.5 rounded-full bg-red-500 transition-[height] duration-75 {i < BAR_COUNT / 2
						? 'max-sm:hidden'
						: ''}"
					style="height: {3 + Math.round(level * 21)}px"
				/>
			{/each}
		</span>
		<span class="text-xs tabular-nums text-gray-500 dark:text-gray-400" aria-live="polite">
			{format(elapsed)} / {format(language.maxSeconds)}
		</span>
		<button
			type="button"
			class="btn h-[2.4rem] rounded-lg bg-transparent p-1 px-[0.5rem] text-gray-400 hover:text-gray-700 dark:hover:text-gray-100"
			title="Cancel recording (Esc)"
			aria-label="Cancel recording"
			on:click={cancel}
		>
			<CarbonClose />
		</button>
		<button
			type="button"
			class="btn h-[2.4rem] rounded-lg bg-transparent p-1 px-[0.7rem] text-red-500 hover:text-red-600"
			title="Stop and send"
			aria-label="Stop recording and send"
			on:click={finish}
		>
			<CarbonStopFilledAlt />
		</button>
	</div>
{:else}
	<div class="my-1 flex h-[2.4rem] items-center self-end">
		{#if languages.length > 1}
			<button
				type="button"
				class="btn h-[2.4rem] rounded-lg bg-transparent px-1.5 text-xs font-semibold uppercase text-gray-400 enabled:hover:text-gray-700 disabled:opacity-60 enabled:dark:hover:text-gray-100 dark:disabled:opacity-40"
				title="Voice language: {labels[language.code]}. Click to change."
				aria-label="Voice language: {labels[language.code]}"
				disabled={disabled || state !== "idle"}
				on:click={cycleLanguage}
			>
				{language.code}
			</button>
		{/if}
		<button
			type="button"
			class="btn h-[2.4rem] rounded-lg bg-transparent p-1 px-[0.7rem] text-gray-400 enabled:hover:text-gray-700 disabled:opacity-60 enabled:dark:hover:text-gray-100 dark:disabled:opacity-40"
			title={state === "transcribing"
				? "Recognising your question…"
				: `Ask by voice in ${labels[language.code]}`}
			aria-label="Ask by voice"
			disabled={disabled || state !== "idle"}
			on:click={start}
		>
			{#if state === "idle"}
				<CarbonMicrophone />
			{:else}
				<EosIconsLoading />
			{/if}
		</button>
	</div>
{/if}
