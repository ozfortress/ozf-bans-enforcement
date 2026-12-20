<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import PublicShell from '#lib/components/PublicShell.svelte';
</script>

<svelte:head>
	<title>ozfortress bans</title>
</svelte:head>

<PublicShell active="home">
	<header class="site-heading">
		<div>
			<h1 class="site-title">Ozfortress bans</h1>
			<p class="site-lead">
				Active ban records and the public ban-check API for the Ozfortress community.
			</p>
		</div>
	</header>

	<div class="home-grid">
		<section class="panel home-panel" aria-labelledby="home-api-heading">
			<h2 id="home-api-heading" class="panel-title">Server ban-check API</h2>
			<p class="panel-note">
				Check active bans and comms for a SteamID or IP. Read-only JSON, no API key or
				registration.
			</p>
			<div class="endpoint-line">
				<span class="endpoint-method">GET</span>
				<code>/api/v1/bans/check</code>
			</div>
			<div class="api-params">
				<code>?steamid=…</code>
				<span>or</span>
				<code>?ip=…</code>
			</div>
			<div class="home-actions">
				<a href="/api" class="btn btn-primary" data-testid="home-api-docs-link">
					API documentation
					<Icon name="arrow-right" size={16} />
				</a>
				<a href="/openapi.json" class="btn btn-ghost">OpenAPI spec</a>
			</div>
		</section>

		<section class="panel home-panel" aria-labelledby="home-bans-heading">
			<h2 id="home-bans-heading" class="panel-title">Public ban list</h2>
			<p class="panel-note">
				Search active bans by player name, SteamID, or reason. Moderator identities and IP
				details are withheld.
			</p>
			<form method="GET" action="/bans" class="home-search" data-testid="home-ban-search-form">
				<label class="field">
					Search active bans
					<input name="search" placeholder="Player, SteamID, or reason" />
				</label>
				<button type="submit" class="btn btn-secondary">
					<Icon name="search" size={15} />
					Search
				</button>
			</form>
			<a href="/bans" class="home-browse-link">
				Browse all active bans
				<Icon name="arrow-right" size={14} />
			</a>
		</section>
	</div>
</PublicShell>
