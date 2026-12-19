<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const fromValue = $derived(
		data.filters.from ? new Date(data.filters.from).toISOString().slice(0, 16) : ''
	);
	const toValue = $derived(
		data.filters.to ? new Date(data.filters.to).toISOString().slice(0, 16) : ''
	);
</script>

<svelte:head>
	<title>Audit log | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-6 py-12">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight" data-testid="audit-heading">Audit log</h1>
		<nav class="flex items-center gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Back to admin</a>
			<a href="/account" class="font-medium text-sky-700 underline">Your account</a>
		</nav>
	</header>

	<form method="GET" class="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4" data-testid="audit-filter-form">
		<label class="flex flex-col gap-1 font-medium">
			Actor admin ID
			<input name="actor" value={data.filters.actorAdminId ?? ''} class="rounded border border-slate-300 px-3 py-2" data-testid="audit-filter-actor" />
		</label>
		<label class="flex flex-col gap-1 font-medium">
			Actor name
			<input name="actor_name" value={data.filters.actorName ?? ''} class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<label class="flex flex-col gap-1 font-medium">
			Action
			<input name="action" value={data.filters.action ?? ''} placeholder="admin.created or admin.*" class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<label class="flex flex-col gap-1 font-medium">
			Entity type
			<input name="entity_type" value={data.filters.entityType ?? ''} class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<label class="flex flex-col gap-1 font-medium">
			Entity ID
			<input name="entity_id" value={data.filters.entityId ?? ''} class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<label class="flex flex-col gap-1 font-medium">
			Severity
			<select name="severity" class="rounded border border-slate-300 px-3 py-2">
				<option value="">Any severity</option>
				{#each ['debug', 'info', 'warning', 'error', 'security'] as severity (severity)}
					<option value={severity} selected={data.filters.severity === severity}>{severity}</option>
				{/each}
			</select>
		</label>
		<label class="flex flex-col gap-1 font-medium">
			From (UTC)
			<input name="from" type="datetime-local" value={fromValue} class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<label class="flex flex-col gap-1 font-medium">
			To (UTC)
			<input name="to" type="datetime-local" value={toValue} class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<label class="flex flex-col gap-1 font-medium sm:col-span-2">
			Text search
			<input name="text" value={data.filters.text ?? ''} class="rounded border border-slate-300 px-3 py-2" />
		</label>
		<button type="submit" class="self-end rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="audit-filter-submit">
			Search
		</button>
	</form>

	<p class="text-sm text-slate-600" data-testid="audit-summary">
		Showing {data.result.rows.length} of {data.result.total} audit event(s).
	</p>

	{#if data.result.rows.length === 0}
		<p class="text-sm text-slate-600" data-testid="audit-empty">No audit events match the current filters.</p>
	{:else}
		<table class="w-full border-collapse text-left text-sm" data-testid="audit-list">
			<thead>
				<tr class="border-b border-slate-300">
					<th class="py-2 pr-3">When (UTC)</th>
					<th class="py-2 pr-3">Actor</th>
					<th class="py-2 pr-3">Action</th>
					<th class="py-2 pr-3">Target</th>
					<th class="py-2 pr-3">Severity</th>
					<th class="py-2 pr-3">Message</th>
				</tr>
			</thead>
			<tbody>
				{#each data.result.rows as row (row.id)}
					<tr class="border-b border-slate-200" data-testid={`audit-row-${row.id}`}>
						<td class="py-2 pr-3 font-mono text-xs">{new Date(row.createdAt).toISOString()}</td>
						<td class="py-2 pr-3">{row.actorName ?? row.actorAdminId ?? 'system'}</td>
						<td class="py-2 pr-3 font-mono text-xs">{row.action ?? ''}</td>
						<td class="py-2 pr-3 text-xs">{row.entityType ?? ''}{row.entityId !== null ? `#${row.entityId}` : ''}</td>
						<td class="py-2 pr-3">{row.severity}</td>
						<td class="py-2 pr-3">{row.message}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</main>
