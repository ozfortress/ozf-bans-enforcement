<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import SteamId from '#lib/components/SteamId.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Admins | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title" data-testid="admin-heading">Admins</h1>
			<p class="page-subtitle">Staff accounts, capabilities, and credentials.</p>
		</div>
		<div class="page-actions">
			<a href="/admin" class="btn btn-ghost btn-sm">
				<Icon name="arrow-left" size={15} />
				Back to admin
			</a>
			<a href="/account" class="btn btn-ghost btn-sm">Your account</a>
		</div>
	</header>

	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="admin-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code data-testid="admin-error-code">{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status" data-testid="admin-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}
	{#if form?.generatedPassword}
		<p class="alert alert-warning" role="status" data-testid="admin-generated-password">
			<Icon name="key" size={17} />
			<span>Temporary password (shown once): <code>{form.generatedPassword}</code></span>
		</p>
	{/if}
	{#if form?.resetUrl}
		<p class="alert alert-warning" role="status" data-testid="admin-reset-url">
			<Icon name="key" size={17} />
			<span>Reset link (shown once): <code>{form.resetUrl}</code></span>
		</p>
	{/if}

	<section class="panel panel-toolbar" aria-labelledby="admin-filter-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="admin-filter-heading" class="panel-title">Filter admins</h2>
			</div>
		</div>
		<form method="GET" class="filter-form" data-testid="admin-filter-form">
			<label class="field">
				Search
				<input name="search" value={data.search} />
			</label>
			<label class="field">
				Group
				<select name="group">
					<option value="">Any group</option>
					{#each data.groups as group (group.id)}
						<option value={String(group.id)} selected={data.selectedGroupId === group.id}>
							{group.name}
						</option>
					{/each}
				</select>
			</label>
			<label class="field">
				Capability
				<select name="capability">
					<option value="">Any capability</option>
					{#each data.capabilityMatrix as group (group.key)}
						{#each group.capabilities as capability (capability.id)}
							<option value={capability.id} selected={data.selectedCapability === capability.id}>
								{capability.id}
							</option>
						{/each}
					{/each}
				</select>
			</label>
			<button type="submit" class="btn btn-primary" data-testid="admin-filter-submit">
				<Icon name="search" size={15} />
				Filter
			</button>
		</form>
	</section>

	<section aria-labelledby="admin-list-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="admin-list-heading" class="panel-title">Admin list</h2>
			</div>
		</div>
		{#if data.admins.length === 0}
			<p class="empty-state" data-testid="admin-empty">No admins match the current filters.</p>
		{:else}
			<div class="table-wrap">
				<table class="data-table" data-testid="admin-list">
					<thead>
						<tr>
							<th scope="col">Username</th>
							<th scope="col">Email</th>
							<th scope="col">Steam ID</th>
							<th scope="col">Groups</th>
							<th scope="col">Capabilities</th>
							<th scope="col">Immunity</th>
						</tr>
					</thead>
					<tbody>
						{#each data.admins as admin (admin.id)}
							<tr data-testid={`admin-row-${admin.username}`}>
								<td>
									<span class="cell-strong">{admin.username}</span>
									{#if admin.effectiveIsOwner}
										<span class="badge-owner">owner</span>
									{/if}
								</td>
								<td>{admin.email ?? 'hidden'}</td>
								<td class="cell-mono">
									{#if admin.steamId}
										<SteamId steamId={admin.steamId} name={admin.username} ozfLink />
									{:else}
										<span class="cell-muted">—</span>
									{/if}
								</td>
								<td>{admin.groups.map((group) => group.name).join(', ')}</td>
								<td class="cell-muted">{admin.effectiveCapabilities.join(', ')}</td>
								<td class="mono">{admin.immunity}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>

	{#if data.permissions.create}
		<section class="panel" aria-labelledby="admin-create-heading">
			<div class="panel-header">
				<div class="panel-heading">
					<h2 id="admin-create-heading" class="panel-title">Add admin</h2>
				</div>
			</div>
			<form method="POST" action="?/create" class="form-grid" data-testid="admin-create-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Username
					<input name="username" required data-testid="admin-create-username" />
				</label>
				<label class="field">
					Email
					<input name="email" type="email" required data-testid="admin-create-email" />
				</label>
				<label class="field">
					Steam ID (optional)
					<input name="steam_id" data-testid="admin-create-steam" />
				</label>
				<label class="field">
					Password (leave blank to generate)
					<input
						name="password"
						type="password"
						autocomplete="new-password"
						data-testid="admin-create-password"
					/>
				</label>
				<label class="field">
					Immunity
					<input
						name="immunity"
						type="number"
						min="0"
						value="0"
						data-testid="admin-create-immunity"
					/>
				</label>
				<fieldset class="span-2">
					<legend>Capabilities</legend>
					<div class="check-grid">
						{#each data.capabilityMatrix as group (group.key)}
							{#each group.capabilities as capability (capability.id)}
								<label class="check-field">
									<input
										type="checkbox"
										name="capabilities"
										value={capability.id}
										data-testid={`create-capability-${capability.id}`}
									/>
									<span>{capability.label}</span>
								</label>
							{/each}
						{/each}
					</div>
				</fieldset>
				{#if data.groups.length > 0}
					<fieldset class="span-2">
						<legend>Groups</legend>
						<div class="check-grid">
							{#each data.groups as group (group.id)}
								<label class="check-field">
									<input
										type="checkbox"
										name="group_ids"
										value={String(group.id)}
										data-testid={`create-group-${group.name}`}
									/>
									<span>{group.name}</span>
								</label>
							{/each}
						</div>
					</fieldset>
				{/if}
				{#if data.profile.isOwner}
					<label class="check-field span-2">
						<input type="checkbox" name="is_owner" value="1" data-testid="admin-create-owner" />
						<span>Owner</span>
					</label>
				{/if}
				<div class="span-2 form-actions">
					<button type="submit" class="btn btn-primary" data-testid="admin-create-submit">
						Create admin
					</button>
				</div>
			</form>
		</section>
	{/if}

	{#if data.permissions.edit || data.permissions.delete}
		<section class="panel" aria-labelledby="admin-manage-heading">
			<div class="panel-header">
				<div class="panel-heading">
					<h2 id="admin-manage-heading" class="panel-title">Manage admins without SMTP</h2>
					<p class="panel-note">
						Generate a temporary password or a one-time reset link here. SMTP is optional and not
						required.
					</p>
				</div>
			</div>
			<div class="catalog-stack">
				{#each data.admins as admin (admin.id)}
					<details class="disclosure" data-testid={`admin-manage-${admin.username}`}>
						<summary>
							<span class="disclosure-icon"><Icon name="plus" size={15} /></span>
							{admin.username}
						</summary>
						<div class="disclosure-body form-grid">
							{#if data.permissions.edit}
								<form
									method="POST"
									action="?/resetPassword"
									class="form-stack"
									data-testid={`admin-reset-password-${admin.username}`}
								>
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="admin_id" value={String(admin.id)} />
									<label class="field">
										New password (blank generates one)
										<input name="new_password" type="password" autocomplete="new-password" />
									</label>
									<div class="form-actions">
										<button type="submit" class="btn btn-secondary btn-sm">
											Set temporary password
										</button>
									</div>
								</form>
								<form method="POST" action="?/issueReset" data-testid={`admin-issue-reset-${admin.username}`}>
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="admin_id" value={String(admin.id)} />
									<button type="submit" class="btn btn-secondary btn-sm">
										Generate one-time reset link
									</button>
								</form>
								<form method="POST" action="?/revokeSessions" data-testid={`admin-revoke-sessions-${admin.username}`}>
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="admin_id" value={String(admin.id)} />
									<button type="submit" class="btn btn-warning btn-sm">Revoke sessions</button>
								</form>
								<form
									method="POST"
									action="?/update"
									class="field-row"
									data-testid={`admin-toggle-active-${admin.username}`}
								>
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="admin_id" value={String(admin.id)} />
									<input type="hidden" name="is_active_present" value="1" />
									<label class="check-field">
										<input type="checkbox" name="is_active" value="1" checked={admin.isActive} />
										<span>Active</span>
									</label>
									<button type="submit" class="btn btn-primary btn-sm">Save active status</button>
								</form>
							{/if}
							{#if data.permissions.delete}
								<form
									method="POST"
									action="?/delete"
									class="form-stack"
									data-testid={`admin-delete-${admin.username}`}
								>
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="admin_id" value={String(admin.id)} />
									<label class="field">
										Delete reason
										<input name="reason" />
									</label>
									<div class="form-actions">
										<button type="submit" class="btn btn-danger btn-sm">Delete admin</button>
									</div>
								</form>
							{/if}
						</div>
					</details>
				{/each}
			</div>
		</section>
	{/if}
</main>
