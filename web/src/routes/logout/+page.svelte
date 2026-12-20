<script lang="ts">
	import PublicShell from '#lib/components/PublicShell.svelte';
</script>

<svelte:head>
	<title>Log out | ozfortress bans</title>
</svelte:head>

<PublicShell active="logout">
	<div class="auth-wrap">
		<div class="auth-card">
			<header>
				<h1 class="auth-title">Log out</h1>
			</header>
			<p class="auth-note">
				<a href="/account">Return to your account</a> to use the logout button.
			</p>
		</div>
	</div>
</PublicShell>
