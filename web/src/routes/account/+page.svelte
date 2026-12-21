<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import OzfProfileLink from '#lib/components/OzfProfileLink.svelte';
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

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Your account</h1>
			<div class="profile-lines">
				<p class="profile-line" data-testid="account-username">{data.profile.username}</p>
				<p class="profile-line" data-testid="account-email">{data.profile.email}</p>
				{#if data.profile.steamId}
					<p class="profile-line profile-link-line">
						<OzfProfileLink
							steamId={data.profile.steamId}
							label="ozfortress profile"
							title="View your ozfortress profile"
							testId="account-ozf-profile-link"
						/>
					</p>
				{/if}
			</div>
		</div>
		<div class="page-actions">
			<a href="/admin" class="btn btn-secondary btn-sm" data-testid="admin-link">
				<Icon name="arrow-left" size={15} />
				Admin
			</a>
		</div>
	</header>

	{#if form?.success}
		<p class="alert alert-success" role="status" data-testid="account-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{:else if form?.error}
		<p class="alert alert-error" role="alert" data-testid="account-error">
			<Icon name="alert" size={17} />
			<span>{form.error}</span>
		</p>
	{/if}

	<div class="account-layout">
		<div class="account-stack">
			<section class="panel" aria-labelledby="permissions-heading">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 id="permissions-heading" class="panel-title">Your permissions</h2>
						<p class="panel-note">Capabilities granted to your account and groups.</p>
					</div>
				</div>
				<ul class="permission-list" data-testid="account-capabilities">
					{#each grantedCapabilities as label, index (index)}
						<li>{label}</li>
					{/each}
				</ul>
				{#if data.menu.owner}
					<p class="owner-tools-link" data-testid="owner-only-menu">
						<a href="/admin/owner">Owner tools</a>
					</p>
				{/if}
			</section>

			<section class="panel" aria-labelledby="email-heading">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 id="email-heading" class="panel-title">Change email</h2>
						<p class="panel-note">Confirm with your current password.</p>
					</div>
				</div>
				<form method="POST" action="?/changeEmail" class="form-stack" data-testid="email-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="field">
						New email
						<input
							name="email"
							type="email"
							required
							value={data.profile.email}
							data-testid="email-new"
						/>
					</label>
					<label class="field">
						Current password
						<input
							name="current_password"
							type="password"
							autocomplete="current-password"
							required
							data-testid="email-current-password"
						/>
					</label>
					<button type="submit" class="btn btn-primary btn-sm" data-testid="email-submit">
						Update email
					</button>
				</form>
			</section>
		</div>

		<section class="panel" aria-labelledby="password-heading">
			<div class="panel-header">
				<div class="panel-heading">
					<h2 id="password-heading" class="panel-title">Change password</h2>
					<p class="panel-note">All other sessions are revoked after a password change.</p>
				</div>
			</div>
			<form method="POST" action="?/changePassword" class="form-stack" data-testid="password-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Current password
					<input
						name="current_password"
						type="password"
						autocomplete="current-password"
						required
						data-testid="password-current"
					/>
				</label>
				<div class="form-grid">
					<label class="field">
						New password
						<input
							name="new_password"
							type="password"
							autocomplete="new-password"
							required
							data-testid="password-new"
						/>
					</label>
					<label class="field">
						Confirm new password
						<input
							name="confirm_password"
							type="password"
							autocomplete="new-password"
							required
							data-testid="password-confirm"
						/>
					</label>
				</div>
				<button type="submit" class="btn btn-primary btn-sm" data-testid="password-submit">
					Change password
				</button>
			</form>
		</section>
	</div>
</main>
