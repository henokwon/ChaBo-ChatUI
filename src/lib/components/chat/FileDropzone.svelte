<script lang="ts">
	import CarbonImage from "~icons/carbon/image";
	import { fileRejection, withMimeType } from "$lib/utils/acceptedFile";
	// import EosIconsLoading from "~icons/eos-icons/loading";

	export let files: File[];
	export let mimeTypes: string[] = [];

	export let onDrag = false;
	export let onDragInner = false;

	async function dropHandle(event: DragEvent) {
		event.preventDefault();
		if (event.dataTransfer && event.dataTransfer.items) {
			// Use DataTransferItemList interface to access the file(s)
			if (event.dataTransfer.items[0].kind === "file") {
				const fileItems = [...event.dataTransfer.items].filter((item) => item.kind === "file");
				// The orchestrator reads only the first attachment, so only one file is accepted.
				if (fileItems.length > 1) {
					setErrorMsg("Drop one file at a time.");
					return;
				}
				const file = fileItems[0]?.getAsFile();

				if (file) {
					const rejection = fileRejection(file, mimeTypes);
					if (rejection) {
						setErrorMsg(rejection);
						return;
					}
					files = [withMimeType(file)];
				}
				onDrag = false;
			}
		}
	}

	function setErrorMsg(errorMsg: string) {
		onDrag = false;
		alert(errorMsg);
	}
</script>

<div
	id="dropzone"
	role="form"
	on:drop={dropHandle}
	on:dragenter={() => (onDragInner = true)}
	on:dragleave={() => (onDragInner = false)}
	on:dragover|preventDefault
	class="relative flex h-28 w-full max-w-4xl flex-col items-center justify-center gap-1 rounded-xl border-2 border-dotted {onDragInner
		? 'border-blue-200 !bg-blue-500/10 text-blue-600 *:pointer-events-none dark:border-blue-600 dark:bg-blue-500/20 dark:text-blue-500'
		: 'bg-gray-100 text-gray-500 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-400'}"
>
	<CarbonImage class="text-xl" />
	<p>Drop File to add to chat</p>
</div>
