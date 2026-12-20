<script lang="ts">
	import type { PageProps } from './$types';

type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
</script>

<svelte:head>
	<title>Settings | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-4xl flex-col gap-6 px-6 py-10">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight">Settings</h1>
		<nav class="flex gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Admin</a>
			<a href="/admin/reasons" class="font-medium text-sky-700 underline">Reasons &amp; presets</a>
			<a href="/admin/discord" class="font-medium text-sky-700 underline">Discord</a>
		</nav>
	</header>

	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="settings-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs">{form.code}</span>{/if}
		</p>
	{:else if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="settings-success">{form.success}</p>
	{/if}

	<section class="rounded border border-slate-300 bg-white p-4 text-sm">
		<h2 class="text-lg font-semibold">Environment secrets</h2>
		<p class="mt-1 text-slate-600">These values are supplied by deployment environment variables. Secret values are never shown in the panel or audit log.</p>
		<ul class="mt-3 space-y-1">
			{#each data.envSecrets as entry (entry.key)}
				<li><code>{entry.envVar}</code> ({entry.key}) — {entry.hasValue ? 'configured' : 'not set'}{entry.source === 'env' ? ' via environment' : ''}</li>
			{/each}
		</ul>
		<p class="mt-2 text-slate-600">SMTP is optional and is not required for this staff-only panel. Public submissions and appeals are disabled.</p>
	</section>

	<form method="POST" action="?/update" class="flex flex-col gap-4 rounded border border-slate-300 bg-white p-4 text-sm" data-testid="settings-form">
		<input type="hidden" name="csrf_token" value={data.csrfToken} />
		{#each data.editable as item (item.key)}
			{#if item.definition && item.entry}
				<label class="flex flex-col gap-1 font-medium">
					<span>{item.definition.description} <code class="text-xs font-normal text-slate-500">{item.key}</code></span>
					{#if item.definition.type === 'boolean'}
						<input type="checkbox" name={item.key} value="1" checked={Boolean(item.entry.value)} class="h-4 w-4 self-start" />
					{:else if item.key === 'dash.intro.text'}
						<textarea name={item.key} rows="3" class="rounded border border-slate-300 px-3 py-2" data-testid={`setting-${item.key}`}>{String(item.entry.value ?? '')}</textarea>
					{:else if item.definition.type === 'integer'}
						<input name={item.key} type="number" value={String(item.entry.value ?? '')} class="rounded border border-slate-300 px-3 py-2" data-testid={`setting-${item.key}`} />
					{:else}
						<input name={item.key} value={String(item.entry.value ?? '')} class="rounded border border-slate-300 px-3 py-2" data-testid={`setting-${item.key}`} />
					{/if}
				</label>
			{/if}
		{/each}
		<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="settings-submit">Save settings</button>
	</form>
</main>
