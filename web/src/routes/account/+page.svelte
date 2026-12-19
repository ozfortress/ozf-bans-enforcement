<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const capabilityLabels = $derived(
		new Map(data.capabilityGroups.flatMap((group) => group.capabilities.map((cap) => [cap.id, cap.label])))
	);
	const grantedCapabilities = $derived(
		data.profile.capabilities.map((id) => capabilityLabels.get(id) ?? id)
	);
</script>

<svelte:head>
	<title>Your account | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-6 py-12">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h1 class="text-3xl font-semibold tracking-tight">Your account</h1>
			<p class="text-sm text-slate-600" data-testid="account-username">{data.profile.username}</p>
			<p class="text-sm text-slate-600" data-testid="account-email">{data.profile.email}</p>
		</div>
		<nav class="flex items-center gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline" data-testid="admin-link">Admin</a>
			<form method="POST" action="/logout">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<button type="submit" class="font-medium text-sky-700 underline" data-testid="logout-button">
					Log out
				</button>
			</form>
		</nav>
	</header>

	{#if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="account-success">
			{form.success}
		</p>
	{:else if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="account-error">
			{form.error}
		</p>
	{/if}

	<section class="space-y-2" aria-labelledby="permissions-heading">
		<h2 id="permissions-heading" class="text-xl font-semibold">Your permissions</h2>
		<ul class="list-disc space-y-1 pl-5 text-sm" data-testid="account-capabilities">
			{#each grantedCapabilities as label, index (index)}
				<li>{label}</li>
			{/each}
		</ul>
		{#if data.menu.owner}
			<p class="text-sm" data-testid="owner-only-menu">
				<a href="/admin/owner" class="font-medium text-sky-700 underline">Owner tools</a>
			</p>
		{/if}
	</section>

	<section class="space-y-3" aria-labelledby="email-heading">
		<h2 id="email-heading" class="text-xl font-semibold">Change email</h2>
		<form method="POST" action="?/changeEmail" class="flex flex-col gap-3" data-testid="email-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 text-sm font-medium">
				New email
				<input
					name="email"
					type="email"
					required
					value={data.profile.email}
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="email-new"
				/>
			</label>
			<label class="flex flex-col gap-1 text-sm font-medium">
				Current password
				<input
					name="current_password"
					type="password"
					autocomplete="current-password"
					required
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="email-current-password"
				/>
			</label>
			<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white" data-testid="email-submit">
				Update email
			</button>
		</form>
	</section>

	<section class="space-y-3" aria-labelledby="password-heading">
		<h2 id="password-heading" class="text-xl font-semibold">Change password</h2>
		<form method="POST" action="?/changePassword" class="flex flex-col gap-3" data-testid="password-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 text-sm font-medium">
				Current password
				<input
					name="current_password"
					type="password"
					autocomplete="current-password"
					required
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="password-current"
				/>
			</label>
			<label class="flex flex-col gap-1 text-sm font-medium">
				New password
				<input
					name="new_password"
					type="password"
					autocomplete="new-password"
					required
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="password-new"
				/>
			</label>
			<label class="flex flex-col gap-1 text-sm font-medium">
				Confirm new password
				<input
					name="confirm_password"
					type="password"
					autocomplete="new-password"
					required
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="password-confirm"
				/>
			</label>
			<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white" data-testid="password-submit">
				Change password
			</button>
		</form>
	</section>
</main>
