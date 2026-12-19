<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Log in | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-12">
	<header class="space-y-2">
		<h1 class="text-3xl font-semibold tracking-tight">Log in</h1>
		<p class="text-sm text-slate-600">Admin access for ozfortress bans.</p>
	</header>

	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="login-error">
			{form.error}
		</p>
	{:else if data.error === 'steam_failed'}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="login-error">
			Steam login failed. Please try again.
		</p>
	{/if}

	{#if data.notice === 'logged_out'}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="login-notice">
			You have been logged out.
		</p>
	{:else if data.notice === 'password_changed'}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="login-notice">
			Password changed. Please log in again.
		</p>
	{:else if data.notice === 'password_reset'}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="login-notice">
			Password reset. Please log in with your new password.
		</p>
	{/if}

	{#if data.normalLogin}
		<form method="POST" class="flex flex-col gap-4" data-testid="login-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<input type="hidden" name="redirect" value={data.redirect} />
			<label class="flex flex-col gap-1 text-sm font-medium">
				Username
				<input
					name="username"
					type="text"
					autocomplete="username"
					required
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="login-username"
				/>
			</label>
			<label class="flex flex-col gap-1 text-sm font-medium">
				Password
				<input
					name="password"
					type="password"
					autocomplete="current-password"
					required
					class="rounded border border-slate-300 px-3 py-2 text-base"
					data-testid="login-password"
				/>
			</label>
			<label class="flex items-center gap-2 text-sm">
				<input name="remember" type="checkbox" data-testid="login-remember" />
				Remember me
			</label>
			<button
				type="submit"
				class="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
				data-testid="login-submit"
			>
				Log in
			</button>
		</form>
	{:else}
		<p class="text-sm text-slate-600" data-testid="login-disabled">Password login is currently disabled.</p>
	{/if}

	{#if data.steamLogin}
		<a href="/login/steam" class="text-sm font-medium text-sky-700 underline" data-testid="steam-login-link">
			Log in with Steam
		</a>
	{/if}

	<p class="text-sm">
		<a href="/lost-password" class="font-medium text-sky-700 underline" data-testid="lost-password-link">
			Forgot your password?
		</a>
	</p>
</main>
