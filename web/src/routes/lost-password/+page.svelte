<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Lost password | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-12">
	<h1 class="text-3xl font-semibold tracking-tight">Lost password</h1>

	{#if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="lost-password-success">
			{form.success}
		</p>
	{:else if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="lost-password-error">
			{form.error}
		</p>
	{/if}

	{#if !data.normalLogin}
		<p class="text-sm text-slate-600" data-testid="lost-password-disabled">Password login is currently disabled.</p>
	{:else if data.token}
		<form method="POST" action="?/reset" class="flex flex-col gap-4" data-testid="reset-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<input type="hidden" name="token" value={data.token} />
			<label class="flex flex-col gap-1 text-sm font-medium">
				New password
				<input name="new_password" type="password" autocomplete="new-password" required class="rounded border border-slate-300 px-3 py-2 text-base" data-testid="reset-password" />
			</label>
			<label class="flex flex-col gap-1 text-sm font-medium">
				Confirm new password
				<input name="confirm_password" type="password" autocomplete="new-password" required class="rounded border border-slate-300 px-3 py-2 text-base" data-testid="reset-password-confirm" />
			</label>
			<button type="submit" class="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white" data-testid="reset-submit">
				Reset password
			</button>
		</form>
	{:else if !data.smtpConfigured}
		<p class="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status" data-testid="lost-password-mail-disabled">
			Password reset email is currently unavailable. Please contact an administrator.
		</p>
	{:else}
		<form method="POST" action="?/request" class="flex flex-col gap-4" data-testid="lost-password-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 text-sm font-medium">
				Email address
				<input name="email" type="email" autocomplete="email" required class="rounded border border-slate-300 px-3 py-2 text-base" data-testid="lost-password-email" />
			</label>
			<button type="submit" class="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white" data-testid="lost-password-submit">
				Send reset link
			</button>
		</form>
	{/if}

	<p class="text-sm">
		<a href="/login" class="font-medium text-sky-700 underline">Back to login</a>
	</p>
</main>
