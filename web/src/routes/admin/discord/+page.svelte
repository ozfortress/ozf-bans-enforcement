<script lang="ts">
	import type { PageProps } from './$types';

type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
</script>

<svelte:head>
	<title>Discord | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-6 py-10">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight">Discord webhooks</h1>
		<nav class="flex gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Admin</a>
			<a href="/admin/settings" class="font-medium text-sky-700 underline">Settings</a>
		</nav>
	</header>

	{#if !data.keyConfigured}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="discord-key-missing">
			APP_ENCRYPTION_KEY is not configured. Webhook URLs cannot be saved or decrypted.
		</p>
	{/if}
	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="discord-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs">{form.code}</span>{/if}
		</p>
	{:else if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="discord-success">{form.success}</p>
	{/if}

	<section class="space-y-4 rounded border border-slate-300 bg-white p-4">
		<h2 class="text-xl font-semibold">Configured webhooks</h2>
		{#if data.webhooks.length === 0}
			<p class="text-sm text-slate-600" data-testid="discord-empty">No Discord webhooks configured.</p>
		{/if}
		{#each data.webhooks as webhook (webhook.id)}
			<div class="space-y-3 rounded border border-slate-200 p-3" data-testid={`webhook-row-${webhook.id}`}>
				<div class="text-sm">
					<span class="font-semibold">{webhook.name}</span>
					<span class="ml-2 font-mono text-xs text-slate-500">{webhook.urlHint ?? 'URL hidden'}</span>
					<span class="ml-2">{webhook.enabled ? 'enabled' : 'disabled'}</span>
				</div>
				<form method="POST" action="?/update" class="grid gap-3 text-sm md:grid-cols-2" data-testid={`webhook-update-form-${webhook.id}`}>
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<input type="hidden" name="webhook_id" value={String(webhook.id)} />
					<label class="flex flex-col gap-1 font-medium">Name<input name="name" value={webhook.name} required class="rounded border border-slate-300 px-2 py-1" /></label>
					<label class="flex flex-col gap-1 font-medium">Replace URL (leave blank to keep)<input name="url" type="url" class="rounded border border-slate-300 px-2 py-1" placeholder="https://discord.com/api/webhooks/..." /></label>
					<label class="flex items-center gap-2 text-xs"><input type="checkbox" name="enabled" value="1" checked={webhook.enabled} /> Enabled</label>
					<fieldset class="md:col-span-2">
						<legend class="font-medium">Events</legend>
						<div class="mt-1 flex flex-wrap gap-3 text-xs">
							{#each data.events as eventName (eventName)}
								<label class="flex items-center gap-1"><input type="checkbox" name="events" value={eventName} checked={webhook.events.includes(eventName)} /> {eventName}</label>
							{/each}
						</div>
					</fieldset>
					<div class="flex gap-2 md:col-span-2">
						<button type="submit" class="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Save</button>
					</div>
				</form>
				<div class="flex gap-2">
					<form method="POST" action="?/test" data-testid={`webhook-test-form-${webhook.id}`}>
						<input type="hidden" name="csrf_token" value={data.csrfToken} />
						<input type="hidden" name="webhook_id" value={String(webhook.id)} />
						<button type="submit" class="rounded bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white">Send test</button>
					</form>
					<form method="POST" action="?/delete" data-testid={`webhook-delete-form-${webhook.id}`}>
						<input type="hidden" name="csrf_token" value={data.csrfToken} />
						<input type="hidden" name="webhook_id" value={String(webhook.id)} />
						<button type="submit" class="rounded bg-red-700 px-3 py-1.5 text-xs font-semibold text-white">Delete</button>
					</form>
				</div>
			</div>
		{/each}
	</section>

	<section class="rounded border border-slate-300 bg-white p-4">
		<h2 class="text-xl font-semibold">Add webhook</h2>
		<form method="POST" action="?/create" class="mt-3 grid gap-3 text-sm md:grid-cols-2" data-testid="webhook-create-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 font-medium">Name<input name="name" required class="rounded border border-slate-300 px-2 py-1" /></label>
			<label class="flex flex-col gap-1 font-medium">Webhook URL<input name="url" type="url" required class="rounded border border-slate-300 px-2 py-1" placeholder="https://discord.com/api/webhooks/..." /></label>
			<label class="flex items-center gap-2 text-xs"><input type="checkbox" name="enabled" value="1" checked /> Enabled</label>
			<fieldset class="md:col-span-2">
				<legend class="font-medium">Events</legend>
				<div class="mt-1 flex flex-wrap gap-3 text-xs">
					{#each data.events as eventName (eventName)}
						<label class="flex items-center gap-1"><input type="checkbox" name="events" value={eventName} checked={eventName.endsWith('.created') || eventName.endsWith('.updated') || eventName.endsWith('.unbanned') || eventName.endsWith('.deleted')} /> {eventName}</label>
					{/each}
				</div>
			</fieldset>
			<div class="md:col-span-2">
				<button type="submit" class="rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="webhook-create-submit">Create webhook</button>
			</div>
		</form>
	</section>

	<section class="rounded border border-slate-300 bg-white p-4">
		<h2 class="text-xl font-semibold">Delivery log</h2>
		{#if data.deliveries.length === 0}
			<p class="mt-2 text-sm text-slate-600" data-testid="delivery-empty">No deliveries yet.</p>
		{:else}
			<div class="mt-3 overflow-x-auto">
				<table class="w-full border-collapse text-left text-sm" data-testid="delivery-list">
					<thead>
						<tr class="border-b border-slate-300">
							<th class="py-2 pr-3">ID</th>
							<th class="py-2 pr-3">Event</th>
							<th class="py-2 pr-3">Status</th>
							<th class="py-2 pr-3">Attempts</th>
							<th class="py-2 pr-3">Error</th>
							<th class="py-2 pr-3">Created</th>
							<th class="py-2 pr-3"></th>
						</tr>
					</thead>
					<tbody>
						{#each data.deliveries as delivery (delivery.id)}
							<tr class="border-b border-slate-200" data-testid={`delivery-row-${delivery.id}`}>
								<td class="py-2 pr-3">#{delivery.id}</td>
								<td class="py-2 pr-3">{delivery.eventType}</td>
								<td class="py-2 pr-3">{delivery.status}</td>
								<td class="py-2 pr-3">{delivery.attempts}</td>
								<td class="py-2 pr-3 text-xs">{delivery.lastError ?? ''}</td>
								<td class="py-2 pr-3 text-xs">{delivery.createdAt.toISOString()}</td>
								<td class="py-2 pr-3">
									{#if delivery.status === 'dead_letter' || delivery.status === 'failed'}
										<form method="POST" action="?/replay">
											<input type="hidden" name="csrf_token" value={data.csrfToken} />
											<input type="hidden" name="delivery_id" value={String(delivery.id)} />
											<button type="submit" class="rounded bg-slate-900 px-2 py-1 text-xs font-semibold text-white">Replay</button>
										</form>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</main>
