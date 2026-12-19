<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Owner tools | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 px-6 py-12">
	<h1 class="text-3xl font-semibold tracking-tight" data-testid="owner-tools-heading">Owner tools</h1>
	<p class="text-sm text-slate-600">Signed in as {data.profile.username}.</p>
	<p class="text-sm">
		<a href="/admin" class="font-medium text-sky-700 underline">Back to admin</a>
	</p>
</main>
