<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import SteamId from '#lib/components/SteamId.svelte';
	import SteamProfile from '#lib/components/SteamProfile.svelte';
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

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Ban #{data.record.id}</h1>
			<p class="page-subtitle">
				<SteamProfile name={data.record.playerName} steamId={data.record.steamId} />
				<span class="status-pill status-{data.record.status}">{data.record.status}</span>
			</p>
		</div>
		<div class="page-actions">
			<a href="/admin/bans" class="btn btn-ghost btn-sm">
				<Icon name="arrow-left" size={15} />
				All bans
			</a>
			<a href="/admin" class="btn btn-ghost btn-sm">Admin</a>
		</div>
	</header>

	{#if data.justCreated}
		<p class="alert alert-success" role="status" data-testid="ban-created-notice">
			<Icon name="check" size={17} />
			<span>Ban created.</span>
		</p>
	{/if}
	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="ban-detail-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code>{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status" data-testid="ban-detail-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}

	<section class="panel" aria-label="Ban details">
		<dl class="detail-grid">
			<div class="detail-item">
				<dt>Target</dt>
				<dd class="mono">
					{#if data.record.targetType === 'ip'}
						{data.record.playerIp}
					{:else}
						<SteamId steamId={data.record.steamId} name={data.record.playerName} />
					{/if}
				</dd>
			</div>
			<div class="detail-item">
				<dt>Type</dt>
				<dd>{data.record.targetType}</dd>
			</div>
			<div class="detail-item">
				<dt>Reason</dt>
				<dd>{data.record.reason}</dd>
			</div>
			<div class="detail-item">
				<dt>Admin</dt>
				<dd>{data.record.adminName ?? (data.record.adminId ? `#${data.record.adminId}` : '—')}</dd>
			</div>
			<div class="detail-item">
				<dt>Created</dt>
				<dd class="mono">{data.record.createdAt.toISOString()}</dd>
			</div>
			<div class="detail-item">
				<dt>Ends</dt>
				<dd class="mono">
					{data.record.isPermanent
						? 'Permanent'
						: data.record.endsAt
							? data.record.endsAt.toISOString()
							: '—'}
				</dd>
			</div>
			{#if data.record.removedAt}
				<div class="detail-item">
					<dt>Removed</dt>
					<dd class="mono">{data.record.removedAt.toISOString()} ({data.record.removalKind})</dd>
				</div>
				<div class="detail-item">
					<dt>Removal reason</dt>
					<dd>{data.record.removalReason ?? '—'}</dd>
				</div>
			{/if}
		</dl>
	</section>

	{#if data.permissions.edit}
		<section class="panel" aria-labelledby="ban-edit-heading">
			<div class="panel-header">
				<div class="panel-heading">
					<h2 id="ban-edit-heading" class="panel-title">Edit ban</h2>
				</div>
			</div>
			<form method="POST" action="?/update" class="form-grid" data-testid="ban-edit-form">
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Target type
					<select name="target_type" bind:value={targetType}>
						<option value="steam">Steam ID</option>
						<option value="ip">IP address</option>
					</select>
				</label>
				<label class="field">
					Player name
					<input
						name="player_name"
						required
						maxlength="128"
						value={data.record.playerName}
					/>
				</label>
				{#if targetType === 'steam'}
					<label class="field">
						Steam ID
						<input name="steam_id" value={data.record.steamId ?? ''} />
					</label>
				{:else}
					<label class="field">
						IP address
						<input name="player_ip" value={data.record.playerIp ?? ''} />
					</label>
				{/if}
				<label class="field">
					Reason preset
					<select name="reason_id">
						<option value="">Custom reason</option>
						{#each data.reasons as reason (reason.id)}
							<option value={String(reason.id)} selected={data.record.reasonId === reason.id}>
								{reason.label}{reason.isActive ? '' : ' (inactive)'}
							</option>
						{/each}
					</select>
				</label>
				<label class="field span-2">
					Reason / custom reason
					<textarea name="reason" rows="2" maxlength="1000">{data.record.reason}</textarea>
				</label>
				<label class="field">
					Duration mode
					<select name="duration_mode" bind:value={durationMode}>
						<option value="permanent">Permanent</option>
						<option value="preset">Length preset</option>
						<option value="custom">Custom length</option>
						<option value="end_date">End date/time ({data.timezone})</option>
					</select>
				</label>
				{#if durationMode === 'preset'}
					<label class="field">
						Length preset
						<select name="preset_id">
							{#each data.presets as preset (preset.id)}
								<option value={String(preset.id)}>{preset.label}</option>
							{/each}
						</select>
					</label>
				{:else if durationMode === 'custom'}
					<div class="field-row">
						<label class="field">
							Amount
							<input
								name="custom_amount"
								type="number"
								min="0.01"
								step="any"
								value={defaultAmount}
							/>
						</label>
						<label class="field">
							Unit
							<select name="custom_unit">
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
					<label class="field">
						End date/time in {data.timezone}
						<input name="ends_at_local" type="datetime-local" value={data.endsLocal} />
					</label>
				{/if}
				<div class="span-2 form-actions">
					<button type="submit" class="btn btn-primary" data-testid="ban-update-submit">
						Save ban
					</button>
				</div>
			</form>
		</section>
	{/if}

	{#if data.permissions.unban || data.permissions.delete || data.permissions.reapply}
		<section class="panel action-panel" aria-label="Ban actions">
			{#if data.permissions.unban && !data.record.removedAt}
				<form method="POST" action="?/unban" class="action-form" data-testid="ban-unban-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="field">
						Unban reason
						<input name="removal_reason" />
					</label>
					<button type="submit" class="btn btn-warning">Unban</button>
				</form>
			{/if}
			{#if data.permissions.delete}
				<form method="POST" action="?/delete" class="action-form" data-testid="ban-delete-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<label class="field">
						Delete reason
						<input name="removal_reason" />
					</label>
					<button type="submit" class="btn btn-danger">Delete</button>
				</form>
			{/if}
			{#if data.permissions.reapply && data.record.status !== 'active'}
				<form method="POST" action="?/reapply" data-testid="ban-reapply-form">
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<button type="submit" class="btn btn-secondary">Reapply</button>
				</form>
			{/if}
		</section>
	{/if}

	<section class="panel" aria-labelledby="ban-comments-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="ban-comments-heading" class="panel-title">Staff comments</h2>
			</div>
		</div>
		{#if data.comments.length === 0}
			<p class="panel-note">No comments.</p>
		{:else}
			<ul class="comment-list">
				{#each data.comments as comment (comment.id)}
					<li class="comment-item">
						<div class="comment-meta">
							<span class="comment-author">{comment.authorName ?? 'Admin'}</span>
							<span class="comment-time">{comment.createdAt.toISOString()}</span>
						</div>
						<p class="comment-body">{comment.body}</p>
						<form method="POST" action="?/deleteComment" class="comment-actions">
							<input type="hidden" name="csrf_token" value={data.csrfToken} />
							<input type="hidden" name="comment_id" value={String(comment.id)} />
							<button type="submit" class="link-button danger">Delete comment</button>
						</form>
					</li>
				{/each}
			</ul>
		{/if}
		<form method="POST" action="?/comment" class="form-stack" data-testid="ban-comment-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="field">
				Add staff comment
				<textarea name="body" rows="2" required maxlength="4000"></textarea>
			</label>
			<div class="form-actions">
				<button type="submit" class="btn btn-primary">Add comment</button>
			</div>
		</form>
	</section>

	{#if data.history}
		<section class="panel" aria-labelledby="ban-history-heading">
			<div class="panel-header">
				<div class="panel-heading">
					<h2 id="ban-history-heading" class="panel-title">Player history</h2>
					<div class="panel-note"><SteamId steamId={data.history.steamId} ozfLink /></div>
				</div>
			</div>
			<div class="history-grid">
				<div class="history-block">
					<h3>Bans ({data.history.bans.length})</h3>
					<ul class="history-list">
						{#each data.history.bans as item (item.id)}
							<li>
								<a href={`/admin/bans/${item.id}`}>#{item.id}</a> — {item.status} — {item.reason}
							</li>
						{/each}
					</ul>
				</div>
				<div class="history-block">
					<h3>Comms ({data.history.comms.length})</h3>
					<ul class="history-list">
						{#each data.history.comms as item (item.id)}
							<li>
								<a href={`/admin/comms/${item.id}`}>#{item.id}</a> — {item.commType} — {item.status}
							</li>
						{/each}
					</ul>
				</div>
			</div>

			<div class="notes-block">
				<h3>Private player notes</h3>
				{#if data.history.notes.length === 0}
					<p class="panel-note">No notes.</p>
				{:else}
					<ul class="notes-list">
						{#each data.history.notes as note (note.id)}
							<li class="note-item">
								<p class="comment-time">{note.authorName ?? 'Admin'} — {note.createdAt.toISOString()}</p>
								<p class="comment-body">{note.body}</p>
								<form method="POST" action="?/deleteNote" class="comment-actions">
									<input type="hidden" name="csrf_token" value={data.csrfToken} />
									<input type="hidden" name="note_id" value={String(note.id)} />
									<button type="submit" class="link-button danger">Delete note</button>
								</form>
							</li>
						{/each}
					</ul>
				{/if}
				{#if data.permissions.note}
					<form method="POST" action="?/note" class="form-stack" data-testid="ban-note-form">
						<input type="hidden" name="csrf_token" value={data.csrfToken} />
						<label class="field">
							Add private note
							<textarea name="body" rows="2" required maxlength="4000"></textarea>
						</label>
						<div class="form-actions">
							<button type="submit" class="btn btn-primary">Add note</button>
						</div>
					</form>
				{/if}
			</div>
		</section>
	{/if}
</main>
