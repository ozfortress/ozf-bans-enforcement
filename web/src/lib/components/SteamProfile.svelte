<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import OzfProfileLink from '#lib/components/OzfProfileLink.svelte';
	import { steamIdFormats } from '../steam-id';

	interface Props {
		name: string;
		steamId?: string | null;
		class?: string;
	}

	let { name, steamId = null, class: className = '' }: Props = $props();
	const formats = $derived(steamIdFormats(steamId));
</script>

{#if formats}
	<span class="steam-profile">
		<a
			class={`steam-profile-link ${className}`}
			href={formats.profileUrl}
			target="_blank"
			rel="noopener noreferrer"
			title={`${name} on Steam`}
			data-testid="steam-profile-link"
		>
			{name}
			<Icon name="external" size={12} />
		</a>
		<OzfProfileLink steamId={formats.steam64} />
	</span>
{:else}
	<span class={className}>{name}</span>
{/if}
