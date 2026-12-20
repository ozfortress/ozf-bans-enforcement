<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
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

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title" data-testid="audit-heading">Audit log</h1>
			<p class="page-subtitle">Search staff actions and denied attempts.</p>
		</div>
		<div class="page-actions">
			<a href="/admin" class="btn btn-ghost btn-sm">
				<Icon name="arrow-left" size={15} />
				Back to admin
			</a>
		</div>
	</header>

	<form method="GET" class="panel form-grid form-grid-4" data-testid="audit-filter-form">
		<label class="field">
			Actor admin ID
			<input
				name="actor"
				value={data.filters.actorAdminId ?? ''}
				data-testid="audit-filter-actor"
			/>
		</label>
		<label class="field">
			Actor name
			<input name="actor_name" value={data.filters.actorName ?? ''} />
		</label>
		<label class="field">
			Action
			<input
				name="action"
				value={data.filters.action ?? ''}
				placeholder="admin.created or admin.*"
			/>
		</label>
		<label class="field">
			Entity type
			<input name="entity_type" value={data.filters.entityType ?? ''} />
		</label>
		<label class="field">
			Entity ID
			<input name="entity_id" value={data.filters.entityId ?? ''} />
		</label>
		<label class="field">
			Severity
			<select name="severity">
				<option value="">Any severity</option>
				{#each ['debug', 'info', 'warning', 'error', 'security'] as severity (severity)}
					<option value={severity} selected={data.filters.severity === severity}>
						{severity}
					</option>
				{/each}
			</select>
		</label>
		<label class="field">
			From (UTC)
			<input name="from" type="datetime-local" value={fromValue} />
		</label>
		<label class="field">
			To (UTC)
			<input name="to" type="datetime-local" value={toValue} />
		</label>
		<label class="field span-2">
			Text search
			<input name="text" value={data.filters.text ?? ''} />
		</label>
		<div class="form-actions span-2">
			<button type="submit" class="btn btn-primary" data-testid="audit-filter-submit">
				<Icon name="search" size={15} />
				Search
			</button>
		</div>
	</form>

	<p class="panel-note" data-testid="audit-summary">
		Showing {data.result.rows.length} of {data.result.total} audit event(s).
	</p>

	{#if data.result.rows.length === 0}
		<p class="empty-state" data-testid="audit-empty">No audit events match the current filters.</p>
	{:else}
		<div class="table-wrap">
			<table class="data-table" data-testid="audit-list">
				<thead>
					<tr>
						<th scope="col">When (UTC)</th>
						<th scope="col">Actor</th>
						<th scope="col">Action</th>
						<th scope="col">Target</th>
						<th scope="col">Severity</th>
						<th scope="col">Message</th>
					</tr>
				</thead>
				<tbody>
					{#each data.result.rows as row (row.id)}
						<tr data-testid={`audit-row-${row.id}`}>
							<td class="cell-mono">{new Date(row.createdAt).toISOString()}</td>
							<td>{row.actorName ?? row.actorAdminId ?? 'system'}</td>
							<td class="cell-mono">{row.action ?? ''}</td>
							<td class="cell-mono">
								{row.entityType ?? ''}{row.entityId !== null ? `#${row.entityId}` : ''}
							</td>
							<td><span class={`status-pill status-${row.severity}`}>{row.severity}</span></td>
							<td>{row.message}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</main>
