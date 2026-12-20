<script lang="ts">
	import BrandMark from '#lib/components/BrandMark.svelte';
</script>

<svelte:head>
	<title>Log out | ozfortress bans</title>
</svelte:head>

<main class="auth-center">
	<a href="/" class="brand-lockup" aria-label="ozfortress bans home">
		<BrandMark size={38} />
		<span class="brand-copy">
			<span class="brand-name">ozfortress</span>
			<span class="brand-sub">bans // control</span>
		</span>
	</a>

	<div class="auth-card">
		<header>
			<h1 class="auth-title">Log out</h1>
		</header>
		<p class="auth-note">
			<a href="/account">Return to your account</a> to use the logout button.
		</p>
	</div>
</main>
