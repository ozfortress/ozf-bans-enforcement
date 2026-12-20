<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import SteamId from '#lib/components/SteamId.svelte';
	import SteamProfile from '#lib/components/SteamProfile.svelte';
	import type { PageProps } from './$types';

	type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
	let durationMode = $state('permanent');
</script>

<svelte:head>
	<title>Comms | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Comms</h1>
			<p class="page-subtitle">Staff-only mute, gag, and silence moderation. {data.total} record(s).</p>
		</div>
	</header>

	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="comm-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code>{form.code}</code>{/if}
			</span>
		</p>
	{/if}

	<section class="panel panel-toolbar" aria-label="Filter comms">
		<form method="GET" class="filter-form" data-testid="comm-filter-form">
			<label class="field">
				Search
				<input name="search" value={data.filters.search} placeholder="Player, SteamID, reason" />
			</label>
			<label class="field">
				Status
				<select name="status">
					<option value="all" selected={data.filters.status === 'all'}>All</option>
					<option value="active" selected={data.filters.status === 'active'}>Active</option>
					<option value="expired" selected={data.filters.status === 'expired'}>Expired</option>
					<option value="removed" selected={data.filters.status === 'removed'}>Removed</option>
					<option value="permanent" selected={data.filters.status === 'permanent'}>Permanent</option>
				</select>
			</label>
			<button type="submit" class="btn btn-primary">
				<Icon name="search" size={15} />
				Filter
			</button>
		</form>
	</section>

	{#if data.permissions.create}
		<details class="disclosure" data-testid="comm-create-panel">
			<summary>
				<span class="disclosure-icon"><Icon name="plus" size={15} /></span>
				Add comms block
			</summary>
			<div class="disclosure-body">
				<form method="POST" action="?/create" class="form-grid" data-testid="comm-create-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="field">
						Player name
						<input name="player_name" required maxlength="128" data-testid="comm-player-name" />
					</label>
					<label class="field">
						Steam ID
						<input
							name="steam_id"
							required
							placeholder="STEAM_0:0:123 or [U:1:123] or 765611..."
							data-testid="comm-steam-id"
						/>
					</label>
					<label class="field">
						Comm type
						<select name="comm_type" data-testid="comm-type">
							<option value="mute">Mute</option>
							<option value="gag">Gag</option>
							<option value="silence">Silence</option>
						</select>
					</label>
					<label class="field">
						Reason preset
						<select name="reason_id" data-testid="comm-reason-id">
							<option value="">Custom reason</option>
							{#each data.reasons as reason (reason.id)}
								<option value={String(reason.id)} disabled={!reason.isActive}>
									{reason.label}{reason.isActive ? '' : ' (inactive)'}
								</option>
							{/each}
						</select>
					</label>
					<label class="field span-2">
						Reason / custom reason
						<textarea name="reason" rows="2" maxlength="1000" data-testid="comm-reason"></textarea>
					</label>
					<label class="field">
						Duration mode
						<select name="duration_mode" bind:value={durationMode} data-testid="comm-duration-mode">
							<option value="permanent">Permanent</option>
							<option value="preset">Length preset</option>
							<option value="custom">Custom length</option>
							<option value="end_date">End date/time ({data.timezone})</option>
						</select>
					</label>
					{#if durationMode === 'preset'}
						<label class="field">
							Length preset
							<select name="preset_id" data-testid="comm-preset-id">
								{#each data.presets as preset (preset.id)}
									<option value={String(preset.id)}>{preset.label}</option>
								{/each}
							</select>
						</label>
					{:else if durationMode === 'custom'}
						<div class="field-row">
							<label class="field">
								Amount
								<input
									name="custom_amount"
									type="number"
									min="0.01"
									step="any"
									data-testid="comm-custom-amount"
								/>
							</label>
							<label class="field">
								Unit
								<select name="custom_unit" data-testid="comm-custom-unit">
									<option value="minutes">Minutes</option>
									<option value="hours">Hours</option>
									<option value="days" selected>Days</option>
									<option value="weeks">Weeks</option>
									<option value="months">Months (30d)</option>
									<option value="years">Years (360d)</option>
								</select>
							</label>
						</div>
					{:else if durationMode === 'end_date'}
						<label class="field">
							End date/time in {data.timezone}
							<input name="ends_at_local" type="datetime-local" data-testid="comm-ends-at" />
						</label>
					{/if}
					<div class="span-2 form-actions">
						<button type="submit" class="btn btn-primary" data-testid="comm-create-submit">
							Create comms block
						</button>
					</div>
				</form>
			</div>
		</details>
	{/if}

	{#if data.rows.length === 0}
		<p class="empty-state" data-testid="comm-empty">No comms blocks match the current filters.</p>
	{:else}
		<div class="table-wrap">
			<table class="data-table" data-testid="comm-list">
				<thead>
					<tr>
						<th scope="col">ID</th>
						<th scope="col">Player</th>
						<th scope="col">Type</th>
						<th scope="col">Steam ID</th>
						<th scope="col">Reason</th>
						<th scope="col">Status</th>
						<th scope="col">Ends</th>
					</tr>
				</thead>
				<tbody>
					{#each data.rows as row (row.id)}
						<tr data-testid={`comm-row-${row.id}`}>
							<td><a href={`/admin/comms/${row.id}`} class="mono">#{row.id}</a></td>
							<td><SteamProfile name={row.playerName} steamId={row.steamId} class="cell-strong" /></td>
							<td><span class="cell-muted">{row.commType}</span></td>
							<td><SteamId steamId={row.steamId} name={row.playerName} class="cell-mono" /></td>
							<td><span class="cell-truncate" title={row.reason}>{row.reason}</span></td>
							<td><span class="status-pill status-{row.status}">{row.status}</span></td>
							<td>
								<span class="cell-muted mono">
									{row.isPermanent
										? 'Permanent'
										: row.endsAt
											? row.endsAt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
											: ''}
								</span>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	{#if data.pageCount > 1}
		<nav class="pagination" aria-label="Comms pagination">
			<span>Page {data.page} of {data.pageCount}</span>
			<div class="pagination-links">
				{#if data.page > 1}
					<a
						href={`?page=${data.page - 1}&search=${encodeURIComponent(data.filters.search)}&status=${data.filters.status}`}
						class="btn btn-secondary btn-sm"
					>
						<Icon name="arrow-left" size={14} />
						Previous
					</a>
				{/if}
				{#if data.page < data.pageCount}
					<a
						href={`?page=${data.page + 1}&search=${encodeURIComponent(data.filters.search)}&status=${data.filters.status}`}
						class="btn btn-secondary btn-sm"
					>
						Next
						<Icon name="arrow-right" size={14} />
					</a>
				{/if}
			</div>
		</nav>
	{/if}
</main>
