<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Admins | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 px-6 py-12">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-semibold tracking-tight" data-testid="admin-heading">Admins</h1>
		<nav class="flex items-center gap-3 text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Back to admin</a>
			<a href="/account" class="font-medium text-sky-700 underline">Your account</a>
		</nav>
	</header>

	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="admin-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs" data-testid="admin-error-code">{form.code}</span>{/if}
		</p>
	{:else if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="admin-success">
			{form.success}
		</p>
	{/if}
	{#if form?.generatedPassword}
		<p class="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="admin-generated-password">
			Temporary password (shown once): <code>{form.generatedPassword}</code>
		</p>
	{/if}
	{#if form?.resetUrl}
		<p class="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm break-all text-amber-900" data-testid="admin-reset-url">
			Reset link (shown once): <code>{form.resetUrl}</code>
		</p>
	{/if}

	<section class="space-y-3" aria-labelledby="admin-filter-heading">
		<h2 id="admin-filter-heading" class="text-xl font-semibold">Filter admins</h2>
		<form method="GET" class="flex flex-wrap items-end gap-3 text-sm" data-testid="admin-filter-form">
			<label class="flex flex-col gap-1 font-medium">
				Search
				<input name="search" value={data.search} class="rounded border border-slate-300 px-3 py-2" />
			</label>
			<label class="flex flex-col gap-1 font-medium">
				Group
				<select name="group" class="rounded border border-slate-300 px-3 py-2">
					<option value="">Any group</option>
					{#each data.groups as group (group.id)}
						<option value={String(group.id)} selected={data.selectedGroupId === group.id}>{group.name}</option>
					{/each}
				</select>
			</label>
			<label class="flex flex-col gap-1 font-medium">
				Capability
				<select name="capability" class="rounded border border-slate-300 px-3 py-2">
					<option value="">Any capability</option>
					{#each data.capabilityMatrix as group (group.key)}
						{#each group.capabilities as capability (capability.id)}
							<option value={capability.id} selected={data.selectedCapability === capability.id}>{capability.id}</option>
						{/each}
					{/each}
				</select>
			</label>
			<button type="submit" class="rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="admin-filter-submit">
				Filter
			</button>
		</form>
	</section>

	<section class="space-y-3" aria-labelledby="admin-list-heading">
		<h2 id="admin-list-heading" class="text-xl font-semibold">Admin list</h2>
		{#if data.admins.length === 0}
			<p class="text-sm text-slate-600" data-testid="admin-empty">No admins match the current filters.</p>
		{:else}
			<table class="w-full border-collapse text-left text-sm" data-testid="admin-list">
				<thead>
					<tr class="border-b border-slate-300">
						<th class="py-2 pr-3">Username</th>
						<th class="py-2 pr-3">Email</th>
						<th class="py-2 pr-3">Steam ID</th>
						<th class="py-2 pr-3">Groups</th>
						<th class="py-2 pr-3">Capabilities</th>
						<th class="py-2 pr-3">Immunity</th>
					</tr>
				</thead>
				<tbody>
					{#each data.admins as admin (admin.id)}
						<tr class="border-b border-slate-200" data-testid={`admin-row-${admin.username}`}>
							<td class="py-2 pr-3 font-medium">
								{admin.username}
								{#if admin.effectiveIsOwner}<span class="ml-1 rounded bg-amber-100 px-1 text-xs">owner</span>{/if}
							</td>
							<td class="py-2 pr-3">{admin.email ?? 'hidden'}</td>
							<td class="py-2 pr-3 font-mono text-xs">{admin.steamId ?? ''}</td>
							<td class="py-2 pr-3">{admin.groups.map((group) => group.name).join(', ')}</td>
							<td class="py-2 pr-3 text-xs">{admin.effectiveCapabilities.join(', ')}</td>
							<td class="py-2 pr-3">{admin.immunity}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>

	{#if data.permissions.create}
		<section class="space-y-3" aria-labelledby="admin-create-heading">
			<h2 id="admin-create-heading" class="text-xl font-semibold">Add admin</h2>
			<form method="POST" action="?/create" class="flex flex-col gap-3 text-sm" data-testid="admin-create-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="flex flex-col gap-1 font-medium">
					Username
					<input name="username" required class="rounded border border-slate-300 px-3 py-2" data-testid="admin-create-username" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Email
					<input name="email" type="email" required class="rounded border border-slate-300 px-3 py-2" data-testid="admin-create-email" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Steam ID (optional)
					<input name="steam_id" class="rounded border border-slate-300 px-3 py-2" data-testid="admin-create-steam" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Password (leave blank to generate)
					<input name="password" type="password" autocomplete="new-password" class="rounded border border-slate-300 px-3 py-2" data-testid="admin-create-password" />
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Immunity
					<input name="immunity" type="number" min="0" value="0" class="rounded border border-slate-300 px-3 py-2" data-testid="admin-create-immunity" />
				</label>
				<fieldset class="flex flex-col gap-1">
					<legend class="font-medium">Capabilities</legend>
					<div class="flex flex-wrap gap-3">
						{#each data.capabilityMatrix as group (group.key)}
							{#each group.capabilities as capability (capability.id)}
								<label class="flex items-center gap-1">
									<input type="checkbox" name="capabilities" value={capability.id} data-testid={`create-capability-${capability.id}`} />
									{capability.label}
								</label>
							{/each}
						{/each}
					</div>
				</fieldset>
				{#if data.groups.length > 0}
					<fieldset class="flex flex-col gap-1">
						<legend class="font-medium">Groups</legend>
						<div class="flex flex-wrap gap-3">
							{#each data.groups as group (group.id)}
								<label class="flex items-center gap-1">
									<input type="checkbox" name="group_ids" value={String(group.id)} data-testid={`create-group-${group.name}`} />
									{group.name}
								</label>
							{/each}
						</div>
					</fieldset>
				{/if}
				{#if data.profile.isOwner}
					<label class="flex items-center gap-2 font-medium">
						<input type="checkbox" name="is_owner" value="1" data-testid="admin-create-owner" />
						Owner
					</label>
				{/if}
				<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="admin-create-submit">
					Create admin
				</button>
			</form>
		</section>
	{/if}

	{#if data.permissions.edit || data.permissions.delete}
		<section class="space-y-3 rounded border border-slate-300 bg-white p-4" aria-labelledby="admin-manage-heading">
			<h2 id="admin-manage-heading" class="text-xl font-semibold">Manage admins without SMTP</h2>
			<p class="text-sm text-slate-600">Generate a temporary password or a one-time reset link here. SMTP is optional and not required.</p>
			{#each data.admins as admin (admin.id)}
				<details class="rounded border border-slate-200 p-3" data-testid={`admin-manage-${admin.username}`}>
					<summary class="cursor-pointer font-medium">{admin.username}</summary>
					<div class="mt-3 grid gap-3 text-sm md:grid-cols-2">
						{#if data.permissions.edit}
							<form method="POST" action="?/resetPassword" class="flex flex-col gap-2" data-testid={`admin-reset-password-${admin.username}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="admin_id" value={String(admin.id)} />
								<label class="flex flex-col gap-1 font-medium">New password (blank generates one)<input name="new_password" type="password" autocomplete="new-password" class="rounded border border-slate-300 px-2 py-1" /></label>
								<button type="submit" class="self-start rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Set temporary password</button>
							</form>
							<form method="POST" action="?/issueReset" data-testid={`admin-issue-reset-${admin.username}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="admin_id" value={String(admin.id)} />
								<button type="submit" class="rounded bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white">Generate one-time reset link</button>
							</form>
							<form method="POST" action="?/revokeSessions" data-testid={`admin-revoke-sessions-${admin.username}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="admin_id" value={String(admin.id)} />
								<button type="submit" class="rounded bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white">Revoke sessions</button>
							</form>
							<form method="POST" action="?/update" class="flex items-center gap-2" data-testid={`admin-toggle-active-${admin.username}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="admin_id" value={String(admin.id)} />
								<input type="hidden" name="is_active_present" value="1" />
								<label class="flex items-center gap-1"><input type="checkbox" name="is_active" value="1" checked={admin.isActive} /> Active</label>
								<button type="submit" class="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Save active status</button>
							</form>
						{/if}
						{#if data.permissions.delete}
							<form method="POST" action="?/delete" class="flex flex-col gap-2" data-testid={`admin-delete-${admin.username}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="admin_id" value={String(admin.id)} />
								<label class="flex flex-col gap-1 font-medium">Delete reason<input name="reason" class="rounded border border-slate-300 px-2 py-1" /></label>
								<button type="submit" class="self-start rounded bg-red-700 px-3 py-1.5 text-xs font-semibold text-white">Delete admin</button>
							</form>
						{/if}
					</div>
				</details>
			{/each}
		</section>
	{/if}
</main>
