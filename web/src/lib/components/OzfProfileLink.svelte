<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import { steamIdFormats } from '../steam-id';

	interface Props {
		steamId?: string | null;
		label?: string;
		title?: string;
		testId?: string;
		class?: string;
	}

	let {
		steamId = null,
		label = 'ozf',
		title = 'View ozfortress profile',
		testId = 'ozf-profile-link',
		class: className = ''
	}: Props = $props();
	const formats = $derived(steamIdFormats(steamId));
</script>

{#if formats}
	<a
		class={`ozf-profile-link ${className}`}
		href={formats.ozfortressUrl}
		target="_blank"
		rel="noopener noreferrer"
		title={title}
		data-testid={testId}
	>
		{label}
		<Icon name="external" size={10} />
	</a>
{/if}
