<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Admin groups | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title" data-testid="groups-heading">Admin groups</h1>
			<p class="page-subtitle">Group staff and assign capabilities by role.</p>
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
		<p class="alert alert-error" role="alert" data-testid="group-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code data-testid="group-error-code">{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status" data-testid="group-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}

	<section aria-labelledby="group-list-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="group-list-heading" class="panel-title">Web admin groups</h2>
			</div>
		</div>
		{#if data.groups.length === 0}
			<p class="empty-state" data-testid="groups-empty">No groups yet.</p>
		{:else}
			<div class="table-wrap">
				<table class="data-table" data-testid="group-list">
					<thead>
						<tr>
							<th scope="col">Name</th>
							<th scope="col">Capabilities</th>
							<th scope="col">Members</th>
							<th scope="col">Position</th>
						</tr>
					</thead>
					<tbody>
						{#each data.groups as group (group.id)}
							<tr data-testid={`group-row-${group.name}`}>
								<td>
									<span class="cell-strong">{group.name}</span>
									{#if group.isOwner}
										<span class="badge-owner">owner</span>
									{/if}
								</td>
								<td class="cell-muted">{group.capabilities.join(', ')}</td>
								<td>{group.members.map((member) => member.username).join(', ')}</td>
								<td class="mono">{group.position}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>

	{#if data.permissions.create}
		<section class="panel" aria-labelledby="group-create-heading">
			<div class="panel-header">
				<div class="panel-heading">
					<h2 id="group-create-heading" class="panel-title">Add group</h2>
				</div>
			</div>
			<form method="POST" action="?/create" class="form-grid" data-testid="group-create-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Group name
					<input name="name" required data-testid="group-create-name" />
				</label>
				<label class="field">
					Position
					<input
						name="position"
						type="number"
						value="0"
						data-testid="group-create-position"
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
										data-testid={`group-capability-${capability.id}`}
									/>
									<span>{capability.label}</span>
								</label>
							{/each}
						{/each}
					</div>
				</fieldset>
				{#if data.profile.isOwner}
					<label class="check-field span-2">
						<input
							type="checkbox"
							name="is_owner"
							value="1"
							data-testid="group-create-owner"
						/>
						<span>Owner group</span>
					</label>
				{/if}
				<div class="span-2 form-actions">
					<button type="submit" class="btn btn-primary" data-testid="group-create-submit">
						Create group
					</button>
				</div>
			</form>
		</section>
	{/if}
</main>
