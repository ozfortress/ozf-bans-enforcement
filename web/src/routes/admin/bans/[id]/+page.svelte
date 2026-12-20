<script lang="ts">
	import type { PageProps } from './$types';

type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
	let durationMode = $state(data.record.isPermanent ? 'permanent' : 'custom');
	let targetType = $state(data.record.targetType === 'ip' ? 'ip' : 'steam');
	const defaultAmount = data.record.lengthSeconds ? String(data.record.lengthSeconds / 86400) : '';
</script>

<svelte:head>
	<title>Ban #{data.record.id} | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 px-6 py-10">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h1 class="text-3xl font-semibold tracking-tight">Ban #{data.record.id}</h1>
			<p class="text-sm text-slate-600">{data.record.playerName} — <span class="font-medium">{data.record.status}</span></p>
		</div>
		<nav class="flex flex-wrap gap-3 text-sm">
			<a href="/admin/bans" class="font-medium text-sky-700 underline">All bans</a>
			<a href="/admin" class="font-medium text-sky-700 underline">Admin</a>
		</nav>
	</header>

	{#if data.justCreated}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="ban-created-notice">Ban created.</p>
	{/if}
	{#if form?.error}
		<p class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="ban-detail-error">
			{form.error}
			{#if form.code}<span class="ml-1 font-mono text-xs">{form.code}</span>{/if}
		</p>
	{:else if form?.success}
		<p class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status" data-testid="ban-detail-success">{form.success}</p>
	{/if}

	<section class="grid gap-3 rounded border border-slate-300 bg-white p-4 text-sm md:grid-cols-2">
		<div><span class="font-semibold">Target:</span> <span class="font-mono">{data.record.targetType === 'ip' ? data.record.playerIp : data.record.steamId}</span></div>
		<div><span class="font-semibold">Type:</span> {data.record.targetType}</div>
		<div><span class="font-semibold">Reason:</span> {data.record.reason}</div>
		<div><span class="font-semibold">Admin:</span> {data.record.adminName ?? (data.record.adminId ? `#${data.record.adminId}` : '—')}</div>
		<div><span class="font-semibold">Created:</span> {data.record.createdAt.toISOString()}</div>
		<div><span class="font-semibold">Ends:</span> {data.record.isPermanent ? 'Permanent' : data.record.endsAt ? data.record.endsAt.toISOString() : '—'}</div>
		{#if data.record.removedAt}
			<div><span class="font-semibold">Removed:</span> {data.record.removedAt.toISOString()} ({data.record.removalKind})</div>
			<div><span class="font-semibold">Removal reason:</span> {data.record.removalReason ?? '—'}</div>
		{/if}
	</section>

	{#if data.permissions.edit}
		<section class="rounded border border-slate-300 bg-white p-4">
			<h2 class="text-xl font-semibold">Edit ban</h2>
			<form method="POST" action="?/update" class="mt-4 grid gap-4 text-sm md:grid-cols-2" data-testid="ban-edit-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="flex flex-col gap-1 font-medium">
					Target type
					<select name="target_type" bind:value={targetType} class="rounded border border-slate-300 px-3 py-2">
						<option value="steam">Steam ID</option>
						<option value="ip">IP address</option>
					</select>
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Player name
					<input name="player_name" required maxlength="128" value={data.record.playerName} class="rounded border border-slate-300 px-3 py-2" />
				</label>
				{#if targetType === 'steam'}
					<label class="flex flex-col gap-1 font-medium">
						Steam ID
						<input name="steam_id" value={data.record.steamId ?? ''} class="rounded border border-slate-300 px-3 py-2" />
					</label>
				{:else}
					<label class="flex flex-col gap-1 font-medium">
						IP address
						<input name="player_ip" value={data.record.playerIp ?? ''} class="rounded border border-slate-300 px-3 py-2" />
					</label>
				{/if}
				<label class="flex flex-col gap-1 font-medium">
					Reason preset
					<select name="reason_id" class="rounded border border-slate-300 px-3 py-2">
						<option value="">Custom reason</option>
						{#each data.reasons as reason (reason.id)}
							<option value={String(reason.id)} selected={data.record.reasonId === reason.id}>{reason.label}{reason.isActive ? '' : ' (inactive)'}</option>
						{/each}
					</select>
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Reason / custom reason
					<textarea name="reason" rows="2" maxlength="1000" class="rounded border border-slate-300 px-3 py-2">{data.record.reason}</textarea>
				</label>
				<label class="flex flex-col gap-1 font-medium">
					Duration mode
					<select name="duration_mode" bind:value={durationMode} class="rounded border border-slate-300 px-3 py-2">
						<option value="permanent">Permanent</option>
						<option value="preset">Length preset</option>
						<option value="custom">Custom length</option>
						<option value="end_date">End date/time ({data.timezone})</option>
					</select>
				</label>
				{#if durationMode === 'preset'}
					<label class="flex flex-col gap-1 font-medium">
						Length preset
						<select name="preset_id" class="rounded border border-slate-300 px-3 py-2">
							{#each data.presets as preset (preset.id)}
								<option value={String(preset.id)}>{preset.label}</option>
							{/each}
						</select>
					</label>
				{:else if durationMode === 'custom'}
					<div class="flex items-end gap-2">
						<label class="flex flex-1 flex-col gap-1 font-medium">
							Amount
							<input name="custom_amount" type="number" min="0.01" step="any" value={defaultAmount} class="rounded border border-slate-300 px-3 py-2" />
						</label>
						<label class="flex flex-col gap-1 font-medium">
							Unit
							<select name="custom_unit" class="rounded border border-slate-300 px-3 py-2">
								<option value="minutes">Minutes</option>
								<option value="hours">Hours</option>
								<option value="days" selected>Days</option>
								<option value="weeks">Weeks</option>
								<option value="months">Months (30d)</option>
								<option value="years">Years (360d)</option>
							</select>
						</label>
					</div>
				{:else if durationMode === 'end_date'}
					<label class="flex flex-col gap-1 font-medium">
						End date/time in {data.timezone}
						<input name="ends_at_local" type="datetime-local" value={data.endsLocal} class="rounded border border-slate-300 px-3 py-2" />
					</label>
				{/if}
				<div class="md:col-span-2">
					<button type="submit" class="rounded bg-slate-900 px-4 py-2 font-semibold text-white" data-testid="ban-update-submit">Save ban</button>
				</div>
			</form>
		</section>
	{/if}

	{#if data.permissions.unban || data.permissions.delete || data.permissions.reapply}
		<section class="flex flex-wrap items-end gap-4 rounded border border-slate-300 bg-white p-4">
			{#if data.permissions.unban && !data.record.removedAt}
				<form method="POST" action="?/unban" class="flex flex-wrap items-end gap-2 text-sm" data-testid="ban-unban-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="flex flex-col gap-1 font-medium">
						Unban reason
						<input name="removal_reason" class="rounded border border-slate-300 px-3 py-2" />
					</label>
					<button type="submit" class="rounded bg-amber-700 px-4 py-2 font-semibold text-white">Unban</button>
				</form>
			{/if}
			{#if data.permissions.delete}
				<form method="POST" action="?/delete" class="flex flex-wrap items-end gap-2 text-sm" data-testid="ban-delete-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="flex flex-col gap-1 font-medium">
						Delete reason
						<input name="removal_reason" class="rounded border border-slate-300 px-3 py-2" />
					</label>
					<button type="submit" class="rounded bg-red-700 px-4 py-2 font-semibold text-white">Delete</button>
				</form>
			{/if}
			{#if data.permissions.reapply && data.record.status !== 'active'}
				<form method="POST" action="?/reapply" data-testid="ban-reapply-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<button type="submit" class="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Reapply</button>
				</form>
			{/if}
		</section>
	{/if}

	<section class="rounded border border-slate-300 bg-white p-4">
		<h2 class="text-xl font-semibold">Staff comments</h2>
		{#if data.comments.length === 0}
			<p class="mt-2 text-sm text-slate-600">No comments.</p>
		{:else}
			<ul class="mt-3 flex flex-col gap-3 text-sm">
				{#each data.comments as comment (comment.id)}
					<li class="rounded border border-slate-200 p-3">
						<div class="flex items-center justify-between gap-2">
							<span class="font-semibold">{comment.authorName ?? 'Admin'}</span>
							<span class="text-xs text-slate-500">{comment.createdAt.toISOString()}</span>
						</div>
						<p class="mt-1 whitespace-pre-wrap">{comment.body}</p>
						<form method="POST" action="?/deleteComment" class="mt-2">
							<input type="hidden" name="csrf_token" value={data.csrfToken} />
							<input type="hidden" name="comment_id" value={String(comment.id)} />
							<button type="submit" class="text-xs text-red-700 underline">Delete comment</button>
						</form>
					</li>
				{/each}
			</ul>
		{/if}
		<form method="POST" action="?/comment" class="mt-4 flex flex-col gap-2 text-sm" data-testid="ban-comment-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 font-medium">
				Add staff comment
				<textarea name="body" rows="2" required maxlength="4000" class="rounded border border-slate-300 px-3 py-2"></textarea>
			</label>
			<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 font-semibold text-white">Add comment</button>
		</form>
	</section>

	{#if data.history}
		<section class="rounded border border-slate-300 bg-white p-4 text-sm">
			<h2 class="text-xl font-semibold">Player history</h2>
			<p class="mt-1 font-mono text-xs">{data.history.steamId}</p>
			<div class="mt-3 grid gap-4 md:grid-cols-2">
				<div>
					<h3 class="font-semibold">Bans ({data.history.bans.length})</h3>
					<ul class="mt-1 space-y-1">
						{#each data.history.bans as item (item.id)}
							<li><a href={`/admin/bans/${item.id}`} class="text-sky-700 underline">#{item.id}</a> — {item.status} — {item.reason}</li>
						{/each}
					</ul>
				</div>
				<div>
					<h3 class="font-semibold">Comms ({data.history.comms.length})</h3>
					<ul class="mt-1 space-y-1">
						{#each data.history.comms as item (item.id)}
							<li><a href={`/admin/comms/${item.id}`} class="text-sky-700 underline">#{item.id}</a> — {item.commType} — {item.status}</li>
						{/each}
					</ul>
				</div>
			</div>
			<div class="mt-4">
				<h3 class="font-semibold">Private player notes</h3>
				{#if data.history.notes.length === 0}
					<p class="text-slate-600">No notes.</p>
				{:else}
					<ul class="mt-2 space-y-2">
						{#each data.history.notes as note (note.id)}
							<li class="rounded border border-slate-200 p-2">
								<div class="text-xs text-slate-500">{note.authorName ?? 'Admin'} — {note.createdAt.toISOString()}</div>
								<p class="whitespace-pre-wrap">{note.body}</p>
								<form method="POST" action="?/deleteNote">
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="note_id" value={String(note.id)} />
									<button type="submit" class="text-xs text-red-700 underline">Delete note</button>
								</form>
							</li>
						{/each}
					</ul>
				{/if}
				{#if data.permissions.note}
					<form method="POST" action="?/note" class="mt-2 flex flex-col gap-2" data-testid="ban-note-form">
						<input type="hidden" name="csrf_token" value={data.csrfToken} />
						<label class="flex flex-col gap-1 font-medium">
							Add private note
							<textarea name="body" rows="2" required maxlength="4000" class="rounded border border-slate-300 px-3 py-2"></textarea>
						</label>
						<button type="submit" class="self-start rounded bg-slate-900 px-4 py-2 font-semibold text-white">Add note</button>
					</form>
				{/if}
			</div>
		</section>
	{/if}
</main>
