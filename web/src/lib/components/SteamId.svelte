<script lang="ts">
	import { tick } from 'svelte';
	import Icon from '#lib/components/Icon.svelte';
	import OzfProfileLink from '#lib/components/OzfProfileLink.svelte';
	import { steamIdFormats } from '../steam-id';

	interface Props {
		steamId?: string | null;
		name?: string | null;
		class?: string;
		profileLink?: boolean;
		ozfLink?: boolean;
	}

	let {
		steamId = null,
		name = null,
		class: className = '',
		profileLink = true,
		ozfLink = false
	}: Props = $props();
	let open = $state(false);
	let copied = $state('');
	let closeButton = $state<HTMLButtonElement | null>(null);
	const formats = $derived(steamIdFormats(steamId));

	async function openDialog(): Promise<void> {
		copied = '';
		open = true;
		await tick();
		closeButton?.focus();
	}

	function closeDialog(): void {
		open = false;
	}

	async function copyText(label: string, value: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(value);
			copied = label;
		} catch {
			const textarea = document.createElement('textarea');
			textarea.value = value;
			textarea.setAttribute('readonly', '');
			textarea.style.position = 'fixed';
			textarea.style.opacity = '0';
			document.body.appendChild(textarea);
			textarea.select();
			document.execCommand('copy');
			textarea.remove();
			copied = label;
		}
	}
</script>

{#if formats}
	<span class={`steam-id ${className}`}>
		{#if profileLink}
			<a
				class="steam-id-link mono"
				href={formats.profileUrl}
				target="_blank"
				rel="noopener noreferrer"
				title="View Steam profile"
				data-testid="steam-profile-id-link"
			>
				{formats.steam64}
				<Icon name="external" size={11} />
			</a>
		{:else}
			<span class="mono">{formats.steam64}</span>
		{/if}
		{#if ozfLink}
			<OzfProfileLink steamId={formats.steam64} />
		{/if}
		<button
			type="button"
			class="copy-trigger"
			aria-label={`Copy SteamID for ${name ?? formats.steam64}`}
			title="Copy SteamID"
			data-testid="steam-copy-open"
			onclick={openDialog}
		>
			<Icon name="copy" size={14} />
		</button>
		{#if open}
			<div
				class="steam-copy-backdrop"
				role="presentation"
				onclick={(event) => {
					if (event.target === event.currentTarget) closeDialog();
				}}
				onkeydown={(event) => {
					if (event.key === 'Escape') closeDialog();
				}}
			>
				<div
					class="steam-copy-dialog"
					role="dialog"
					aria-modal="true"
					aria-label="Copy SteamID"
					data-testid="steam-copy-dialog"
				>
					<div class="steam-copy-head">
						<div>
							<h2 class="steam-copy-title">Copy SteamID</h2>
							{#if name}<p class="steam-copy-name">{name}</p>{/if}
						</div>
						<button
							bind:this={closeButton}
							type="button"
							class="steam-copy-close"
							aria-label="Close copy SteamID dialog"
							data-testid="steam-copy-close"
							onclick={closeDialog}
						>
							<Icon name="close" size={17} />
						</button>
					</div>
					<div class="steam-copy-rows">
						{#each [['Steam64', formats.steam64], ['Steam2', formats.steam2], ['Steam3', formats.steam3]] as [label, value] (label)}
							<div class="steam-copy-row">
								<span class="steam-copy-label">{label}</span>
								<code class="steam-copy-value">{value}</code>
								<button
									type="button"
									class="btn btn-secondary btn-sm"
									data-testid={`steam-copy-${label.toLowerCase()}`}
									onclick={() => copyText(label, value)}
								>
									{copied === label ? 'Copied' : 'Copy'}
								</button>
							</div>
						{/each}
					</div>
					<div class="steam-copy-links">
						<OzfProfileLink
							steamId={formats.steam64}
							label="Open ozfortress profile"
							testId="ozf-profile-dialog-link"
						/>
					</div>
				</div>
			</div>
		{/if}
	</span>
{:else}
	<span class={className}>{steamId || '—'}</span>
{/if}
