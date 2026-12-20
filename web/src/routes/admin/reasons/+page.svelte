<script lang="ts">
	import type { PageProps } from './$types';

type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
</script>

<svelte:head>
	<title>Reasons &amp; presets | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-6 py-10">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight">Reasons &amp; duration presets</h1>
		<nav class="flex gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Admin</a>
			<a href="/admin/settings" class="font-medium text-sky-700 underline">Settings</a>
		</nav>
	</header>

	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="reasons-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs">{form.code}</span>{/if}
		</p>
	{:else if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="reasons-success">{form.success}</p>
	{/if}

	<section class="space-y-3 rounded border border-slate-300 bg-white p-4">
		<h2 class="text-xl font-semibold">Ban reasons</h2>
		<div class="space-y-3">
			{#each data.reasons as reason (reason.id)}
				<form method="POST" action="?/updateReason" class="grid gap-2 border-b border-slate-200 pb-3 text-sm md:grid-cols-[1fr_2fr_auto_auto]" data-testid={`reason-row-${reason.id}`}>
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<input type="hidden" name="reason_id" value={String(reason.id)} />
					<label class="flex flex-col gap-1 font-medium">Label<input name="label" value={reason.label} class="rounded border border-slate-300 px-2 py-1" /></label>
					<label class="flex flex-col gap-1 font-medium">Description<input name="description" value={reason.description ?? ''} class="rounded border border-slate-300 px-2 py-1" /></label>
					<label class="flex items-center gap-1 text-xs"><input type="checkbox" name="is_active" value="1" checked={reason.isActive} /> Active</label>
					<div class="flex items-center gap-2">
						<button type="submit" class="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Save</button>
						<button type="submit" formaction="?/deleteReason" class="rounded bg-red-700 px-3 py-1.5 text-xs font-semibold text-white">Delete</button>
					</div>
				</form>
			{/each}
		</div>
		<form method="POST" action="?/createReason" class="grid gap-2 text-sm md:grid-cols-[1fr_2fr_auto_auto]" data-testid="reason-create-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 font-medium">Label<input name="label" required class="rounded border border-slate-300 px-2 py-1" /></label>
			<label class="flex flex-col gap-1 font-medium">Description<input name="description" class="rounded border border-slate-300 px-2 py-1" /></label>
			<label class="flex items-center gap-1 text-xs"><input type="checkbox" name="is_active" value="1" checked /> Active</label>
			<button type="submit" class="self-end rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Add reason</button>
		</form>
	</section>

	<section class="space-y-3 rounded border border-slate-300 bg-white p-4">
		<h2 class="text-xl font-semibold">Duration presets</h2>
		<div class="space-y-3">
			{#each data.presets as preset (preset.id)}
				<form method="POST" action="?/updatePreset" class="grid gap-2 border-b border-slate-200 pb-3 text-sm md:grid-cols-[1fr_1fr_1fr_auto_auto_auto]" data-testid={`preset-row-${preset.id}`}>
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<input type="hidden" name="preset_id" value={String(preset.id)} />
					<label class="flex flex-col gap-1 font-medium">Name<input name="name" value={preset.name} class="rounded border border-slate-300 px-2 py-1" /></label>
					<label class="flex flex-col gap-1 font-medium">Label<input name="label" value={preset.label} class="rounded border border-slate-300 px-2 py-1" /></label>
					<label class="flex flex-col gap-1 font-medium">Days<input name="length_amount" type="number" min="0.01" step="any" value={String(preset.lengthSeconds / 86400)} class="rounded border border-slate-300 px-2 py-1" /><input type="hidden" name="length_unit" value="days" /></label>
					<label class="flex items-center gap-1 text-xs"><input type="checkbox" name="is_active" value="1" checked={preset.isActive} /> Active</label>
					<button type="submit" class="self-end rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Save</button>
					<button type="submit" formaction="?/deletePreset" class="self-end rounded bg-red-700 px-3 py-1.5 text-xs font-semibold text-white">Delete</button>
				</form>
			{/each}
		</div>
		<form method="POST" action="?/createPreset" class="grid gap-2 text-sm md:grid-cols-[1fr_1fr_1fr_auto_auto]" data-testid="preset-create-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 font-medium">Name<input name="name" required class="rounded border border-slate-300 px-2 py-1" placeholder="e.g. 2w" /></label>
			<label class="flex flex-col gap-1 font-medium">Label<input name="label" required class="rounded border border-slate-300 px-2 py-1" placeholder="e.g. 2 weeks" /></label>
			<div class="flex items-end gap-2">
				<label class="flex flex-1 flex-col gap-1 font-medium">Length<input name="length_amount" type="number" min="0.01" step="any" required class="rounded border border-slate-300 px-2 py-1" /></label>
				<select name="length_unit" class="rounded border border-slate-300 px-2 py-1">
					<option value="days">Days</option>
					<option value="hours">Hours</option>
					<option value="weeks">Weeks</option>
					<option value="months">Months (30d)</option>
					<option value="years">Years (360d)</option>
				</select>
			</div>
			<label class="flex items-center gap-1 text-xs"><input type="checkbox" name="is_active" value="1" checked /> Active</label>
			<button type="submit" class="self-end rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Add preset</button>
		</form>
	</section>
</main>
