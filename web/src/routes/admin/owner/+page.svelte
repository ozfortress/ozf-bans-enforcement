<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Owner tools | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title" data-testid="owner-tools-heading">Owner tools</h1>
			<p class="page-subtitle">Owner-only workspace for {data.profile.username}.</p>
		</div>
	</header>

	<section class="panel owner-tools-card" aria-label="Owner access">
		<span class="module-icon"><Icon name="key" size={19} /></span>
		<div class="panel-heading">
			<h2 class="panel-title">Owner access</h2>
			<p class="panel-note">
				You are signed in as {data.profile.username}. Owner-only tools and audit access are
				available from the staff navigation.
			</p>
		</div>
		<div class="form-actions">
			<a href="/admin" class="btn btn-secondary btn-sm">
				<Icon name="arrow-left" size={15} />
				Back to admin
			</a>
		</div>
	</section>
</main>
