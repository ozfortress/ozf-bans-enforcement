<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Admin groups | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 px-6 py-12">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight" data-testid="groups-heading">Admin groups</h1>
		<nav class="flex items-center gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Back to admin</a>
			<a href="/account" class="font-medium text-sky-700 underline">Your account</a>
		</nav>
	</header>

	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="group-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs" data-testid="group-error-code">{form.code}</span>{/if}
		</p>
	{:else if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="group-success">
			{form.success}
		</p>
	{/if}

	<section class="space-y-3" aria-labelledby="group-list-heading">
		<h2 id="group-list-heading" class="text-xl font-semibold">Web admin groups</h2>
		{#if data.groups.length === 0}
			<p class="text-sm text-slate-600" data-testid="groups-empty">No groups yet.</p>
		{:else}
			<table class="w-full border-collapse text-left text-sm" data-testid="group-list">
				<thead>
					<tr class="border-b border-slate-300">
						<th class="py-2 pr-3">Name</th>
						<th class="py-2 pr-3">Capabilities</th>
						<th class="py-2 pr-3">Members</th>
						<th class="py-2 pr-3">Position</th>
					</tr>
				</thead>
				<tbody>
					{#each data.groups as group (group.id)}
						<tr class="border-b border-slate-200" data-testid={`group-row-${group.name}`}>
							<td class="py-2 pr-3 font-medium">
								{group.name}
								{#if group.isOwner}<span class="ml-1 rounded bg-amber-100 px-1 text-xs">owner</span>{/if}
							</td>
							<td class="py-2 pr-3 text-xs">{group.capabilities.join(', ')}</td>
							<td class="py-2 pr-3">{group.members.map((member) => member.username).join(', ')}</td>
							<td class="py-2 pr-3">{group.position}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>

	{#if data.permissions.create}
		<section class="space-y-3" aria-labelledby="group-create-heading">
			<h2 id="group-create-heading" class="text-xl font-semibold">Add group</h2>
			<form method="POST" action="?/create" class="flex flex-col gap-3 text-sm" data-testid="group-create-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="flex flex-col gap-1 font-medium">
					Group name
					<input name="name" required class="rounded border border-slate-300 px-3 py-2" data-testid="group-create-name" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Position
					<input name="position" type="number" value="0" class="rounded border border-slate-300 px-3 py-2" data-testid="group-create-position" />
				</label>
				<fieldset class="flex flex-col gap-1">
					<legend class="font-medium">Capabilities</legend>
					<div class="flex flex-wrap gap-3">
						{#each data.capabilityMatrix as group (group.key)}
							{#each group.capabilities as capability (capability.id)}
								<label class="flex items-center gap-1">
									<input type="checkbox" name="capabilities" value={capability.id} data-testid={`group-capability-${capability.id}`} />
									{capability.label}
								</label>
							{/each}
						{/each}
					</div>
				</fieldset>
				{#if data.profile.isOwner}
					<label class="flex items-center gap-2 font-medium">
						<input type="checkbox" name="is_owner" value="1" data-testid="group-create-owner" />
						Owner group
					</label>
				{/if}
				<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="group-create-submit">
					Create group
				</button>
			</form>
		</section>
	{/if}
</main>
