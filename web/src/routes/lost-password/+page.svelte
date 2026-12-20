<script lang="ts">
	import BrandMark from '#lib/components/BrandMark.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Lost password | ozfortress bans</title>
</svelte:head>

<main class="auth-center">
	<a href="/" class="brand-lockup" aria-label="ozfortress bans home">
		<BrandMark size={38} />
		<span class="brand-copy">
			<span class="brand-name">ozfortress</span>
			<span class="brand-sub">bans // control</span>
		</span>
	</a>

	<div class="auth-card">
		<header>
			<h1 class="auth-title">Lost password</h1>
			<p class="auth-sub">Request a reset for your staff account.</p>
		</header>

		{#if form?.success}
			<p class="alert alert-success" role="status" data-testid="lost-password-success">
				<Icon name="check" size={17} />
				<span>{form.success}</span>
			</p>
		{:else if form?.error}
			<p class="alert alert-error" role="alert" data-testid="lost-password-error">
				<Icon name="alert" size={17} />
				<span>{form.error}</span>
			</p>
		{/if}

		{#if !data.normalLogin}
			<p class="alert alert-info" role="status" data-testid="lost-password-disabled">
				<Icon name="info" size={17} />
				<span>Password login is currently disabled.</span>
			</p>
		{:else if data.token}
			<form method="POST" action="?/reset" class="form-stack" data-testid="reset-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<input type="hidden" name="token" value={data.token} />
				<label class="field">
					New password
					<input
						name="new_password"
						type="password"
						autocomplete="new-password"
						required
						data-testid="reset-password"
					/>
				</label>
				<label class="field">
					Confirm new password
					<input
						name="confirm_password"
						type="password"
						autocomplete="new-password"
						required
						data-testid="reset-password-confirm"
					/>
				</label>
				<button type="submit" class="btn btn-primary btn-block" data-testid="reset-submit">
					Reset password
				</button>
			</form>
		{:else if !data.smtpConfigured}
			<p class="alert alert-warning" role="status" data-testid="lost-password-mail-disabled">
				<Icon name="info" size={17} />
				<span>Password reset email is currently unavailable. Please contact an administrator.</span>
			</p>
		{:else}
			<form method="POST" action="?/request" class="form-stack" data-testid="lost-password-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Email address
					<input
						name="email"
						type="email"
						autocomplete="email"
						required
						data-testid="lost-password-email"
					/>
				</label>
				<button type="submit" class="btn btn-primary btn-block" data-testid="lost-password-submit">
					Send reset link
				</button>
			</form>
		{/if}

		<p class="auth-note">
			<a href="/login">Back to login</a>
		</p>
	</div>
</main>
