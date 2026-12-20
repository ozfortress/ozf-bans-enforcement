<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
</script>

<svelte:head>
	<title>Settings | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Settings</h1>
			<p class="page-subtitle">Site, display, login, and API controls for the staff panel.</p>
		</div>
	</header>

	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="settings-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code>{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status" data-testid="settings-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}

	<section class="panel" aria-labelledby="env-secrets-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="env-secrets-heading" class="panel-title">Environment secrets</h2>
				<p class="panel-note">
					These values are supplied by deployment environment variables. Secret values are
					never shown in the panel or audit log.
				</p>
			</div>
		</div>
		<ul class="env-list">
			{#each data.envSecrets as entry (entry.key)}
				<li>
					<code>{entry.envVar}</code>
					<span>({entry.key}) — {entry.hasValue ? 'configured' : 'not set'}{entry.source === 'env' ? ' via environment' : ''}</span>
				</li>
			{/each}
		</ul>
		<p class="panel-note env-note">
			SMTP is optional and is not required for this staff-only panel. Public submissions and
			appeals are disabled.
		</p>
	</section>

	<form
		method="POST"
		action="?/update"
		class="panel form-stack"
		data-testid="settings-form"
	>
		<input type="hidden" name="csrf_token" value={data.csrfToken} />
		{#each data.editable as item (item.key)}
			{#if item.definition && item.entry}
				{#if item.definition.type === 'boolean'}
					<label class="check-field">
						<input
							type="checkbox"
							name={item.key}
							value="1"
							checked={Boolean(item.entry.value)}
						/>
						<span>
							{item.definition.description}
							<code>{item.key}</code>
						</span>
					</label>
				{:else if item.key === 'dash.intro.text'}
					<label class="field">
						<span>
							{item.definition.description}
							<code>{item.key}</code>
						</span>
						<textarea name={item.key} rows="3" data-testid={`setting-${item.key}`}>{String(item.entry.value ?? '')}</textarea>
					</label>
				{:else if item.definition.type === 'integer'}
					<label class="field">
						<span>
							{item.definition.description}
							<code>{item.key}</code>
						</span>
						<input
							name={item.key}
							type="number"
							value={String(item.entry.value ?? '')}
							data-testid={`setting-${item.key}`}
						/>
					</label>
				{:else}
					<label class="field">
						<span>
							{item.definition.description}
							<code>{item.key}</code>
						</span>
						<input
							name={item.key}
							value={String(item.entry.value ?? '')}
							data-testid={`setting-${item.key}`}
						/>
					</label>
				{/if}
			{/if}
		{/each}
		<div class="form-actions">
			<button type="submit" class="btn btn-primary" data-testid="settings-submit">
				Save settings
			</button>
		</div>
	</form>
</main>
