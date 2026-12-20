<script lang="ts">
	import BrandMark from '#lib/components/BrandMark.svelte';
	import Icon from '#lib/components/Icon.svelte';
</script>

<svelte:head>
	<title>ozfortress bans</title>
</svelte:head>

<main class="landing">
	<header class="landing-header">
		<a href="/" class="brand-lockup" aria-label="ozfortress bans home">
			<BrandMark size={40} />
			<span class="brand-copy">
				<span class="brand-name">ozfortress</span>
				<span class="brand-sub">bans // control</span>
			</span>
		</a>
		<span class="landing-status">Staff only</span>
	</header>

	<section class="landing-hero" aria-labelledby="landing-title">
		<div class="landing-copy">
			<h1 class="landing-title" id="landing-title">ozfortress <span>bans</span></h1>
			<p class="landing-lead">
				Staff-only ban and communication restriction management for ozfortress. Server
				enforcement uses the public ban-check API.
			</p>
			<nav class="landing-actions" aria-label="Entry">
				<a href="/login" class="btn btn-primary" data-testid="home-login-link">
					Staff login
					<Icon name="arrow-right" size={16} />
				</a>
				<a href="/admin" class="btn btn-secondary" data-testid="home-account-link">
					Admin panel
				</a>
			</nav>
		</div>

		<aside class="hero-board" aria-label="System overview">
			<div class="board-head">
				<span>Match control</span>
				<BrandMark size={28} />
			</div>
			<dl class="board-list">
				<div class="board-row">
					<dt class="board-key"><Icon name="ban" size={17} /> Bans</dt>
					<dd class="board-value">Ban records</dd>
				</div>
				<div class="board-row">
					<dt class="board-key"><Icon name="comms" size={17} /> Comms</dt>
					<dd class="board-value">Mute · Gag · Silence</dd>
				</div>
				<div class="board-row">
					<dt class="board-key"><Icon name="shield" size={17} /> Public API</dt>
					<dd class="board-value">Ban checks for servers</dd>
				</div>
			</dl>
			<div class="board-endpoint">
				<Icon name="key" size={14} />
				<span>/api/v1/bans/check</span>
			</div>
		</aside>
	</section>

	<footer class="landing-foot">
		<span>Ozfortress community moderation</span>
		<span>Staff access only</span>
	</footer>
</main>
