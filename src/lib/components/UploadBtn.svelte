<script lang="ts">
	import CarbonUpload from "~icons/carbon/upload";
	import type { Model } from "$lib/types/Model";
	import {
		extensionsFor,
		fileRejection,
		fileTypeNames,
		withMimeType,
	} from "$lib/utils/acceptedFile";

	export let classNames = "";
	export let files: File[];
	export let mimeTypes: string[];
	export let currentModel: Model;

	let input: HTMLInputElement;

	const onFileChange = () => {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;

		const rejection = fileRejection(file, mimeTypes);
		if (rejection) {
			alert(rejection);
			return;
		}

		// The orchestrator reads only the first attachment, so a new file replaces the previous one.
		files = [withMimeType(file)];
	};

	$: typeNames = fileTypeNames(currentModel?.multimodalAcceptedMimetypes || []);

	// Extensions as well as MIME types, because browsers often report documents with an empty type.
	$: acceptString = [...mimeTypes, ...mimeTypes.flatMap(extensionsFor)].join(",");

	$: buttonText = typeNames.length > 0 ? `Upload file (${typeNames.join("/")})` : "Upload file";
</script>

<label
	class="btn relative h-8 cursor-pointer rounded-lg border bg-app-surface px-3 py-1 text-sm text-gray-500 shadow-sm focus-within:ring-2 focus-within:ring-gray-300 hover:bg-app-surface/70 dark:border-gray-600 dark:text-gray-300 dark:focus-within:ring-gray-500 {classNames}"
>
	<input
		bind:this={input}
		class="sr-only"
		type="file"
		on:change={onFileChange}
		accept={acceptString}
	/>
	<CarbonUpload class="mr-2 text-xxs" aria-hidden="true" />
	{buttonText}
</label>
