<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import PublicShell from '#lib/components/PublicShell.svelte';
	import SteamId from '#lib/components/SteamId.svelte';
	import SteamProfile from '#lib/components/SteamProfile.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	function formatDate(iso: string, timezone: string): string {
		return new Intl.DateTimeFormat('en-GB', {
			timeZone: timezone,
			day: '2-digit',
			month: 'short',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			hour12: false,
			timeZoneName: 'short'
		}).format(new Date(iso));
	}

	function pageHref(page: number): string {
		const params = new URLSearchParams();
		if (data.search !== '') params.set('search', data.search);
		if (page > 1) params.set('page', String(page));
		const query = params.toString();
		return query === '' ? '/bans' : `/bans?${query}`;
	}
</script>

<svelte:head>
	<title>Ban list | ozfortress bans</title>
</svelte:head>

<PublicShell active="bans">
	<header class="site-heading">
		<div>
			<h1 class="site-title" data-testid="public-bans-heading">Public ban list</h1>
			<p class="site-lead">
				Active bans only. Moderator identities and IP details are withheld.
			</p>
		</div>
		<p class="result-count" data-testid="public-bans-summary">{data.total} active ban(s)</p>
	</header>

	<section class="panel panel-toolbar" aria-label="Search public bans">
		<form method="GET" action="/bans" class="filter-form" data-testid="public-bans-filter-form">
			<label class="field">
				Search active bans
				<input
					name="search"
					value={data.search}
					maxlength="100"
					placeholder="Player, SteamID, or reason"
					data-testid="public-bans-search"
				/>
			</label>
			<button type="submit" class="btn btn-primary" data-testid="public-bans-submit">
				<Icon name="search" size={15} />
				Search
			</button>
			{#if data.search !== ''}
				<a href="/bans" class="btn btn-ghost" data-testid="public-bans-clear">Clear</a>
			{/if}
		</form>
	</section>

	{#if data.rows.length === 0}
		<p class="empty-state" data-testid="public-bans-empty">
			{data.search === ''
				? 'No active bans are currently listed.'
				: 'No active bans match the current search.'}
		</p>
	{:else}
		<div class="table-wrap">
			<table class="data-table" data-testid="public-ban-list">
				<thead>
					<tr>
						<th scope="col">Ban</th>
						<th scope="col">Player</th>
						<th scope="col">Target</th>
						<th scope="col">Reason</th>
						<th scope="col">Banned</th>
						<th scope="col">Ends</th>
					</tr>
				</thead>
				<tbody>
					{#each data.rows as row (row.id)}
						<tr data-testid={`public-ban-row-${row.id}`}>
							<td class="mono">#{row.id}</td>
							<td>
								<SteamProfile name={row.playerName} steamId={row.steamId} class="cell-strong" />
							</td>
							<td>
								{#if row.steamId}
									<SteamId steamId={row.steamId} name={row.playerName} class="cell-mono" />
								{:else}
									<span class="cell-mono">{row.target}</span>
								{/if}
							</td>
							<td>
								<span class="cell-truncate" title={row.reason}>{row.reason}</span>
							</td>
							<td>
								<time class="cell-muted mono" datetime={row.createdAt}>
									{formatDate(row.createdAt, data.timezone)}
								</time>
							</td>
							<td>
								<span class="cell-muted mono">
									{row.isPermanent
										? 'Permanent'
										: row.endsAt
											? formatDate(row.endsAt, data.timezone)
											: '—'}
								</span>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	{#if data.pageCount > 1}
		<nav class="pagination" aria-label="Public ban list pagination" data-testid="public-bans-pagination">
			<span>Page {data.page} of {data.pageCount}</span>
			<div class="pagination-links">
				{#if data.page > 1}
					<a href={pageHref(data.page - 1)} class="btn btn-secondary btn-sm">
						<Icon name="arrow-left" size={14} />
						Previous
					</a>
				{/if}
				{#if data.page < data.pageCount}
					<a href={pageHref(data.page + 1)} class="btn btn-secondary btn-sm">
						Next
						<Icon name="arrow-right" size={14} />
					</a>
				{/if}
			</div>
		</nav>
	{/if}

	<p class="site-note">
		Need a live decision for a server plugin or script? Use the
		<a href="/api">ban-check API</a>. Staff moderation is behind
		<a href="/login">staff login</a>.
	</p>
</PublicShell>
