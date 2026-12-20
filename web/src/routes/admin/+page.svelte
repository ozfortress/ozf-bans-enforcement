<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Admin | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-6 py-12">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight">Admin</h1>
		<nav class="flex items-center gap-3 text-sm">
			<a href="/account" class="font-medium text-sky-700 underline" data-testid="account-link">Your account</a>
		</nav>
	</header>

	<p class="text-sm text-slate-600" data-testid="admin-welcome">Signed in as {data.profile.username}.</p>

	<ul class="flex flex-col gap-2 text-sm">
		{#if data.menu.bans}
			<li data-testid="menu-bans">
				<a href="/admin/bans" class="font-medium text-sky-700 underline">Bans</a>
			</li>
			<li data-testid="menu-comms">
				<a href="/admin/comms" class="font-medium text-sky-700 underline">Comms</a>
			</li>
			<li>
				<a href="/admin/evidence" class="font-medium text-sky-700 underline">Evidence uploads</a>
			</li>
		{/if}
		{#if data.menu.admins}
			<li data-testid="menu-admins">
				<a href="/admin/admins" class="font-medium text-sky-700 underline">Admins</a>
			</li>
		{/if}
		{#if data.menu.groups}
			<li data-testid="menu-groups">
				<a href="/admin/groups" class="font-medium text-sky-700 underline">Admin groups</a>
			</li>
		{/if}
		{#if data.menu.settings}
			<li data-testid="menu-settings">
				<a href="/admin/settings" class="font-medium text-sky-700 underline">Settings</a>
			</li>
			<li>
				<a href="/admin/reasons" class="font-medium text-sky-700 underline">Reasons &amp; duration presets</a>
			</li>
			<li>
				<a href="/admin/discord" class="font-medium text-sky-700 underline">Discord webhooks</a>
			</li>
		{/if}
		{#if data.menu.audit}
			<li data-testid="menu-audit">
				<a href="/admin/audit" class="font-medium text-sky-700 underline">Audit log</a>
			</li>
		{/if}
		{#if data.menu.owner}
			<li data-testid="menu-owner">
				<a href="/admin/owner" class="font-medium text-sky-700 underline">Owner tools</a>
			</li>
		{/if}
	</ul>

	<p class="text-sm text-slate-600">
		This panel is for ozfortress staff only. Public submissions, appeals, and comments are disabled.
	</p>
</main>
