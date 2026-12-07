<script lang="ts">
	import { base } from "$app/paths";

	import Logo from "$lib/components/icons/Logo.svelte";
	import CarbonContrast from "~icons/carbon/contrast";
	import CarbonInformation from "~icons/carbon/information";
	import CarbonLocked from "~icons/carbon/locked";
	import { switchTheme } from "$lib/switchTheme";
	import { isAborted } from "$lib/stores/isAborted";
	import { env as envPublic } from "$env/dynamic/public";
	import NavConversationItem from "./NavConversationItem.svelte";
	import type { LayoutData } from "../../routes/$types";
	import type { ConvSidebar } from "$lib/types/ConvSidebar";
	import type { Model } from "$lib/types/Model";
	import { page } from "$app/stores";

	export let conversations: Promise<ConvSidebar[]>;
	export let canLogin: boolean;
	export let user: LayoutData["user"];

	function handleNewChatClick() {
		isAborted.set(true);
	}

	const dateRanges = [
		new Date().setDate(new Date().getDate() - 1),
		new Date().setDate(new Date().getDate() - 7),
		new Date().setMonth(new Date().getMonth() - 1),
	];

	$: groupedConversations = conversations.then((convs) => ({
		today: convs.filter(({ updatedAt }) => updatedAt.getTime() > dateRanges[0]),
		week: convs.filter(
			({ updatedAt }) => updatedAt.getTime() > dateRanges[1] && updatedAt.getTime() < dateRanges[0]
		),
		month: convs.filter(
			({ updatedAt }) => updatedAt.getTime() > dateRanges[2] && updatedAt.getTime() < dateRanges[1]
		),
		older: convs.filter(({ updatedAt }) => updatedAt.getTime() < dateRanges[2]),
	}));

	const titles: { [key: string]: string } = {
		today: "Today",
		week: "This week",
		month: "This month",
		older: "Older",
	} as const;

	// Visitors without a management session can only read shared links, so there is no chat to start.
	$: signedOut = $page.data.managementSignIn && !$page.data.user;

	const nModels: number = $page.data.models.filter((el: Model) => !el.unlisted).length;

	// Longer configured app names need a smaller sidebar title so "New Chat" never gets squeezed
	// into wrapping. Auto-picks a size by name length; PUBLIC_APP_NAME_FONT_SIZE (e.g. "1rem",
	// "18px") overrides it directly, read at runtime so a deployment can tune it via its .env alone
	// — no rebuild, same as PUBLIC_APP_BACKGROUND. A malformed override is ignored.
	const appName = envPublic.PUBLIC_APP_NAME ?? "";
	const autoTitleSizeClass =
		appName.length > 18 ? "text-sm" : appName.length > 11 ? "text-base" : "text-lg";
	const appNameFontSize = /^\d+(\.\d+)?(px|rem|em)$/.test(envPublic.PUBLIC_APP_NAME_FONT_SIZE ?? "")
		? envPublic.PUBLIC_APP_NAME_FONT_SIZE
		: undefined;
</script>

<div class="sticky top-0 flex flex-none items-center justify-between gap-2 px-3 py-3.5 max-sm:pt-0">
	<a
		class="flex min-w-0 items-center gap-1 rounded-xl font-semibold {appNameFontSize
			? ''
			: autoTitleSizeClass}"
		style={appNameFontSize ? `font-size: ${appNameFontSize}` : undefined}
		href="{envPublic.PUBLIC_ORIGIN}{base}/"
	>
		<Logo classNames="shrink-0" />
		{appName}
	</a>
	{#if !signedOut}
		<a
			href={`${base}/`}
			on:click={handleNewChatClick}
			class="flex shrink-0 whitespace-nowrap rounded-lg border bg-app-surface px-2 py-0.5 text-center shadow-sm hover:shadow-none dark:border-gray-600 sm:text-smd"
		>
			New Chat
		</a>
	{/if}
</div>
<div
	class="scrollbar-custom flex flex-col gap-1 overflow-y-auto rounded-r-xl from-app-surface px-3 pb-3 pt-2 text-[.9rem] dark:from-app-surface/30 max-sm:bg-gradient-to-t md:bg-gradient-to-l"
>
	{#if envPublic.PUBLIC_MANAGED_CHAT_ENABLED === "true"}
		<a
			href={base + "/managed"}
			data-sveltekit-reload
			class="mx-3 my-2 rounded-lg border border-gray-300 p-3 text-sm font-semibold dark:border-gray-700"
			>Chat with documents</a
		>
	{/if}

	{#await groupedConversations}
		{#if $page.data.nConversations > 0}
			<div class="overflow-y-hidden">
				<div class="flex animate-pulse flex-col gap-4">
					<div class="h-4 w-24 rounded bg-gray-200 dark:bg-gray-700" />
					{#each Array(100) as _}
						<div class="ml-2 h-5 w-4/5 gap-5 rounded bg-gray-200 dark:bg-gray-700" />
					{/each}
				</div>
			</div>
		{/if}
	{:then groupedConversations}
		<div class="flex flex-col gap-1">
			{#each Object.entries(groupedConversations) as [group, convs]}
				{#if convs.length}
					<h4 class="mb-1.5 mt-4 pl-0.5 text-sm text-gray-400 first:mt-0 dark:text-gray-500">
						{titles[group]}
					</h4>
					{#each convs as conv}
						<NavConversationItem on:editConversationTitle on:deleteConversation {conv} />
					{/each}
				{/if}
			{/each}
		</div>
	{/await}
</div>
<div
	class="mt-0.5 flex flex-col gap-1 rounded-r-xl p-3 text-sm md:bg-gradient-to-l md:from-app-surface md:dark:from-app-surface/30"
>
	{#if user?.username || user?.email}
		<form
			action="{base}/logout"
			method="post"
			class="group flex items-center gap-1.5 rounded-lg pl-2.5 pr-2 hover:bg-app-surface/70"
		>
			<span
				class="flex h-9 flex-none shrink items-center gap-1.5 truncate pr-2 text-gray-500 dark:text-gray-400"
				>{user?.username || user?.email}</span
			>
			{#if !user.logoutDisabled}
				<button
					type="submit"
					class="ml-auto h-6 flex-none items-center gap-1.5 rounded-md border bg-white px-2 text-gray-700 shadow-sm group-hover:flex hover:shadow-none dark:border-gray-600 dark:bg-gray-600 dark:text-gray-400 dark:hover:text-gray-300 md:hidden"
				>
					Sign Out
				</button>
			{/if}
		</form>
	{/if}
	{#if canLogin}
		<form action="{base}/login" method="POST" target="_parent">
			<button
				type="submit"
				class="flex h-9 w-full flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
			>
				Login
			</button>
		</form>
	{/if}
	<button
		on:click={switchTheme}
		type="button"
		class="flex h-9 flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
	>
		<CarbonContrast />
		Theme
	</button>
	{#if nModels > 0}
		<a
			href="{base}/models"
			class="flex h-9 flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
		>
			<CarbonInformation />
			About
		</a>
	{/if}
	<a
		href="{base}/privacy"
		class="flex h-9 flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
	>
		<CarbonLocked />
		Privacy & Legal
	</a>
	{#if $page.data.enableAssistants}
		<a
			href="{base}/assistants"
			class="flex h-9 flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
		>
			Assistants
		</a>
	{/if}
	{#if $page.data.enableCommunityTools}
		<a
			href="{base}/tools"
			class="flex h-9 flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
		>
			Tools
			<span
				class="ml-auto rounded-full border border-purple-300 px-2 py-0.5 text-xs text-purple-500 dark:border-purple-500 dark:text-purple-400"
				>New</span
			>
		</a>
	{/if}

	<!-- <a
		href="{base}/settings"
		class="flex h-9 flex-none items-center gap-1.5 rounded-lg pl-2.5 pr-2 text-gray-500 hover:bg-app-surface/70 dark:text-gray-400"
	>
		Settings
	</a> -->
</div>
