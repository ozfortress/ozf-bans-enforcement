<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import PublicShell from '#lib/components/PublicShell.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Log in | ozfortress bans</title>
</svelte:head>

<PublicShell active="login">
	<div class="auth-wrap">
		<div class="auth-card">
			<header>
				<h1 class="auth-title">Log in</h1>
				<p class="auth-sub">Staff access to the ozfortress bans panel.</p>
			</header>

			{#if form?.error}
				<p class="alert alert-error" role="alert" data-testid="login-error">
					<Icon name="alert" size={17} />
					<span>{form.error}</span>
				</p>
			{:else if data.error === 'steam_failed'}
				<p class="alert alert-error" role="alert" data-testid="login-error">
					<Icon name="alert" size={17} />
					<span>Steam login failed. Please try again.</span>
				</p>
			{/if}

			{#if data.notice === 'logged_out'}
				<p class="alert alert-success" role="status" data-testid="login-notice">
					<Icon name="check" size={17} />
					<span>You have been logged out.</span>
				</p>
			{:else if data.notice === 'password_changed'}
				<p class="alert alert-success" role="status" data-testid="login-notice">
					<Icon name="check" size={17} />
					<span>Password changed. Please log in again.</span>
				</p>
			{:else if data.notice === 'password_reset'}
				<p class="alert alert-success" role="status" data-testid="login-notice">
					<Icon name="check" size={17} />
					<span>Password reset. Please log in with your new password.</span>
				</p>
			{/if}

			{#if data.normalLogin}
				<form method="POST" class="form-stack" data-testid="login-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<input type="hidden" name="redirect" value={data.redirect} />
					<label class="field">
						Username
						<input
							name="username"
							type="text"
							autocomplete="username"
							required
							data-testid="login-username"
						/>
					</label>
					<label class="field">
						Password
						<input
							name="password"
							type="password"
							autocomplete="current-password"
							required
							data-testid="login-password"
						/>
					</label>
					<label class="check-field">
						<input name="remember" type="checkbox" data-testid="login-remember" />
						<span>Remember me</span>
					</label>
					<button type="submit" class="btn btn-primary btn-block" data-testid="login-submit">
						Log in
					</button>
				</form>
			{:else}
				<p class="alert alert-info" role="status" data-testid="login-disabled">
					<Icon name="info" size={17} />
					<span>Password login is currently disabled.</span>
				</p>
			{/if}

			{#if data.steamLogin}
				<div class="auth-divider">or</div>
				<a href="/login/steam" class="btn btn-secondary btn-block" data-testid="steam-login-link">
					Log in with Steam
					<Icon name="arrow-right" size={15} />
				</a>
			{/if}

			<p class="auth-note">
				Password resets are issued by an owner from
				<a href="/login">Admin → Admins</a>.
			</p>
		</div>
	</div>
</PublicShell>
