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
	<title>Bans | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Bans</h1>
			<p class="page-subtitle">Staff-only moderation. {data.total} record(s).</p>
		</div>
	</header>

	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="ban-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code>{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}

	<section class="panel panel-toolbar" aria-label="Filter bans">
		<form method="GET" class="filter-form" data-testid="ban-filter-form">
			<label class="field">
				Search
				<input name="search" value={data.filters.search} placeholder="Player, SteamID, IP, reason" />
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
			<label class="field">
				Target
				<select name="target_type">
					<option value="" selected={data.filters.targetType === ''}>Any</option>
					<option value="steam" selected={data.filters.targetType === 'steam'}>Steam</option>
					<option value="ip" selected={data.filters.targetType === 'ip'}>IP</option>
				</select>
			</label>
			<button type="submit" class="btn btn-primary">
				<Icon name="search" size={15} />
				Filter
			</button>
		</form>
	</section>

	{#if data.permissions.create}
		<details class="disclosure" data-testid="ban-create-panel">
			<summary>
				<span class="disclosure-icon"><Icon name="plus" size={15} /></span>
				Add ban
			</summary>
			<div class="disclosure-body">
				<form method="POST" action="?/create" class="form-grid" data-testid="ban-create-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="field">
						Target type
						<select name="target_type" data-testid="ban-target-type">
							<option value="steam">Steam ID</option>
							<option value="ip">IP address</option>
						</select>
					</label>
					<label class="field">
						Player name
						<input name="player_name" required maxlength="128" data-testid="ban-player-name" />
					</label>
					<label class="field">
						Steam ID (for Steam target)
						<input
							name="steam_id"
							placeholder="STEAM_0:0:123 or [U:1:123] or 765611..."
							data-testid="ban-steam-id"
						/>
					</label>
					<label class="field">
						IP address (for IP target)
						<input name="player_ip" data-testid="ban-player-ip" />
					</label>
					<label class="field">
						Reason preset
						<select name="reason_id" data-testid="ban-reason-id">
							<option value="">Custom reason</option>
							{#each data.reasons as reason (reason.id)}
								<option value={String(reason.id)} disabled={!reason.isActive}>
									{reason.label}{reason.isActive ? '' : ' (inactive)'}
								</option>
							{/each}
						</select>
					</label>
					<label class="field">
						Reason / custom reason
						<textarea
							name="reason"
							rows="2"
							maxlength="1000"
							placeholder="Required when no preset is selected"
							data-testid="ban-reason"
						></textarea>
					</label>
					<label class="field">
						Duration mode
						<select name="duration_mode" bind:value={durationMode} data-testid="ban-duration-mode">
							<option value="permanent">Permanent</option>
							<option value="preset">Length preset</option>
							<option value="custom">Custom length</option>
							<option value="end_date">End date/time ({data.timezone})</option>
						</select>
					</label>
					{#if durationMode === 'preset'}
						<label class="field">
							Length preset
							<select name="preset_id" data-testid="ban-preset-id">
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
									data-testid="ban-custom-amount"
								/>
							</label>
							<label class="field">
								Unit
								<select name="custom_unit" data-testid="ban-custom-unit">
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
							<input name="ends_at_local" type="datetime-local" data-testid="ban-ends-at" />
						</label>
					{/if}
					<div class="span-2 form-actions">
						<button type="submit" class="btn btn-primary" data-testid="ban-create-submit">
							Create ban
						</button>
					</div>
				</form>
			</div>
		</details>
	{/if}

	{#if data.rows.length === 0}
		<p class="empty-state" data-testid="ban-empty">No bans match the current filters.</p>
	{:else}
		<div class="table-wrap">
			<table class="data-table" data-testid="ban-list">
				<thead>
					<tr>
						<th scope="col">ID</th>
						<th scope="col">Player</th>
						<th scope="col">Target</th>
						<th scope="col">Reason</th>
						<th scope="col">Status</th>
						<th scope="col">Ends</th>
						<th scope="col">Admin</th>
					</tr>
				</thead>
				<tbody>
					{#each data.rows as row (row.id)}
						<tr data-testid={`ban-row-${row.id}`}>
							<td><a href={`/admin/bans/${row.id}`} class="mono">#{row.id}</a></td>
							<td>
								<SteamProfile
									name={row.playerName}
									steamId={row.targetType === 'steam' ? row.steamId : null}
									class="cell-strong"
								/>
							</td>
							<td>
								{#if row.targetType === 'steam'}
									<SteamId steamId={row.steamId} name={row.playerName} class="cell-mono" />
								{:else}
									<span class="cell-mono">{row.playerIp}</span>
								{/if}
							</td>
							<td>
								<span class="cell-truncate" title={row.reason}>{row.reason}</span>
							</td>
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
							<td>
								<span class="cell-muted">
									{row.adminName ?? (row.adminId ? `#${row.adminId}` : '—')}
								</span>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	{#if data.pageCount > 1}
		<nav class="pagination" aria-label="Bans pagination">
			<span>Page {data.page} of {data.pageCount}</span>
			<div class="pagination-links">
				{#if data.page > 1}
					<a
						href={`?page=${data.page - 1}&search=${encodeURIComponent(data.filters.search)}&status=${data.filters.status}&target_type=${data.filters.targetType}`}
						class="btn btn-secondary btn-sm"
					>
						<Icon name="arrow-left" size={14} />
						Previous
					</a>
				{/if}
				{#if data.page < data.pageCount}
					<a
						href={`?page=${data.page + 1}&search=${encodeURIComponent(data.filters.search)}&status=${data.filters.status}&target_type=${data.filters.targetType}`}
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
