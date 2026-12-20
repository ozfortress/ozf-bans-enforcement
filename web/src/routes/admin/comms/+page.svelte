<script lang="ts">
	import type { PageProps } from './$types';

type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
	let durationMode = $state('permanent');
</script>

<svelte:head>
	<title>Comms | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-6 py-10">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h1 class="text-3xl font-semibold tracking-tight">Comms</h1>
			<p class="text-sm text-slate-600">Staff-only mute, gag, and silence moderation. {data.total} record(s).</p>
		</div>
		<nav class="flex flex-wrap items-center gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Admin</a>
			<a href="/admin/bans" class="font-medium text-sky-700 underline">Bans</a>
			<a href="/account" class="font-medium text-sky-700 underline">Account</a>
		</nav>
	</header>

	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="comm-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs">{form.code}</span>{/if}
		</p>
	{/if}

	<section>
		<form method="GET" class="flex flex-wrap items-end gap-3 text-sm" data-testid="comm-filter-form">
			<label class="flex flex-col gap-1 font-medium">
				Search
				<input name="search" value={data.filters.search} class="rounded border border-slate-300 px-3 py-2" placeholder="Player, SteamID, reason" />
			</label>
			<label class="flex flex-col gap-1 font-medium">
				Status
				<select name="status" class="rounded border border-slate-300 px-3 py-2">
					<option value="all" selected={data.filters.status === 'all'}>All</option>
					<option value="active" selected={data.filters.status === 'active'}>Active</option>
					<option value="expired" selected={data.filters.status === 'expired'}>Expired</option>
					<option value="removed" selected={data.filters.status === 'removed'}>Removed</option>
					<option value="permanent" selected={data.filters.status === 'permanent'}>Permanent</option>
				</select>
			</label>
			<button type="submit" class="rounded bg-slate-900 px-4 py-2 font-semibold text-white">Filter</button>
		</form>
	</section>

	{#if data.permissions.create}
		<details class="rounded border border-slate-300 bg-white p-4" data-testid="comm-create-panel">
			<summary class="cursor-pointer text-lg font-semibold">Add comms block</summary>
			<form method="POST" action="?/create" class="mt-4 grid gap-4 text-sm md:grid-cols-2" data-testid="comm-create-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="flex flex-col gap-1 font-medium">
					Player name
					<input name="player_name" required maxlength="128" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-player-name" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Steam ID
					<input name="steam_id" required class="rounded border border-slate-300 px-3 py-2" placeholder="STEAM_0:0:123 or [U:1:123] or 765611..." data-testid="comm-steam-id" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Comm type
					<select name="comm_type" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-type">
						<option value="mute">Mute</option>
						<option value="gag">Gag</option>
						<option value="silence">Silence</option>
					</select>
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Reason preset
					<select name="reason_id" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-reason-id">
						<option value="">Custom reason</option>
						{#each data.reasons as reason (reason.id)}
							<option value={String(reason.id)} disabled={!reason.isActive}>{reason.label}{reason.isActive ? '' : ' (inactive)'}</option>
						{/each}
					</select>
				</label>
				<label class="flex flex-col gap-1 font-medium md:col-span-2">
					Reason / custom reason
					<textarea name="reason" rows="2" maxlength="1000" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-reason"></textarea>
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Duration mode
					<select name="duration_mode" bind:value={durationMode} class="rounded border border-slate-300 px-3 py-2" data-testid="comm-duration-mode">
						<option value="permanent">Permanent</option>
						<option value="preset">Length preset</option>
						<option value="custom">Custom length</option>
						<option value="end_date">End date/time ({data.timezone})</option>
					</select>
				</label>
				{#if durationMode === 'preset'}
					<label class="flex flex-col gap-1 font-medium">
						Length preset
						<select name="preset_id" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-preset-id">
							{#each data.presets as preset (preset.id)}
								<option value={String(preset.id)}>{preset.label}</option>
							{/each}
						</select>
					</label>
				{:else if durationMode === 'custom'}
					<div class="flex items-end gap-2">
						<label class="flex flex-1 flex-col gap-1 font-medium">
							Amount
							<input name="custom_amount" type="number" min="0.01" step="any" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-custom-amount" />
						</label>
						<label class="flex flex-col gap-1 font-medium">
							Unit
							<select name="custom_unit" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-custom-unit">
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
					<label class="flex flex-col gap-1 font-medium">
						End date/time in {data.timezone}
						<input name="ends_at_local" type="datetime-local" class="rounded border border-slate-300 px-3 py-2" data-testid="comm-ends-at" />
					</label>
				{/if}
				<div class="md:col-span-2">
					<button type="submit" class="rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="comm-create-submit">Create comms block</button>
				</div>
			</form>
		</details>
	{/if}

	<section class="overflow-x-auto">
		{#if data.rows.length === 0}
			<p class="text-sm text-slate-600" data-testid="comm-empty">No comms blocks match the current filters.</p>
		{:else}
			<table class="w-full border-collapse text-left text-sm" data-testid="comm-list">
				<thead>
					<tr class="border-b border-slate-300">
						<th class="py-2 pr-3">ID</th>
						<th class="py-2 pr-3">Player</th>
						<th class="py-2 pr-3">Type</th>
						<th class="py-2 pr-3">Steam ID</th>
						<th class="py-2 pr-3">Reason</th>
						<th class="py-2 pr-3">Status</th>
						<th class="py-2 pr-3">Ends</th>
					</tr>
				</thead>
				<tbody>
					{#each data.rows as row (row.id)}
						<tr class="border-b border-slate-200" data-testid={`comm-row-${row.id}`}>
							<td class="py-2 pr-3"><a href={`/admin/comms/${row.id}`} class="font-medium text-sky-700 underline">#{row.id}</a></td>
							<td class="py-2 pr-3 font-medium">{row.playerName}</td>
							<td class="py-2 pr-3">{row.commType}</td>
							<td class="py-2 pr-3 font-mono text-xs">{row.steamId}</td>
							<td class="py-2 pr-3 max-w-xs truncate">{row.reason}</td>
							<td class="py-2 pr-3">{row.status}</td>
							<td class="py-2 pr-3">{row.isPermanent ? 'Permanent' : row.endsAt ? row.endsAt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : ''}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>

	{#if data.pageCount > 1}
		<nav class="flex items-center gap-3 text-sm">
			{#if data.page > 1}
				<a href={`?page=${data.page - 1}&search=${encodeURIComponent(data.filters.search)}&status=${data.filters.status}`} class="text-sky-700 underline">Previous</a>
			{/if}
			<span>Page {data.page} of {data.pageCount}</span>
			{#if data.page < data.pageCount}
				<a href={`?page=${data.page + 1}&search=${encodeURIComponent(data.filters.search)}&status=${data.filters.status}`} class="text-sky-700 underline">Next</a>
			{/if}
		</nav>
	{/if}
</main>
