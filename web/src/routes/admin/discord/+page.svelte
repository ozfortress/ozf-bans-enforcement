<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
</script>

<svelte:head>
	<title>Discord | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Discord webhooks</h1>
			<p class="page-subtitle">Encrypted webhook delivery for moderation events.</p>
		</div>
	</header>

	{#if !data.keyConfigured}
		<p class="alert alert-error" role="alert" data-testid="discord-key-missing">
			<Icon name="alert" size={17} />
			<span>APP_ENCRYPTION_KEY is not configured. Webhook URLs cannot be saved or decrypted.</span>
		</p>
	{/if}
	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="discord-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code>{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status" data-testid="discord-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}

	<section class="panel" aria-labelledby="configured-webhooks-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="configured-webhooks-heading" class="panel-title">Configured webhooks</h2>
				<p class="panel-note">Webhook URLs are encrypted at rest and shown only as a short hint.</p>
			</div>
		</div>

		{#if data.webhooks.length === 0}
			<p class="empty-state" data-testid="discord-empty">No Discord webhooks configured.</p>
		{:else}
			<div class="webhook-list">
				{#each data.webhooks as webhook (webhook.id)}
					<div class="webhook-card" data-testid={`webhook-row-${webhook.id}`}>
						<div class="webhook-head">
							<div class="webhook-meta">
								<span class="webhook-name">{webhook.name}</span>
								<span
									class={`status-pill ${webhook.enabled ? 'status-active' : 'status-neutral'}`}
								>
									{webhook.enabled ? 'enabled' : 'disabled'}
								</span>
							</div>
							<code>{webhook.urlHint ?? 'URL hidden'}</code>
						</div>

						<form
							method="POST"
							action="?/update"
							class="form-grid"
							data-testid={`webhook-update-form-${webhook.id}`}
						>
							<input type="hidden" name="csrf_token" value={data.csrfToken} />
							<input type="hidden" name="webhook_id" value={String(webhook.id)} />
							<label class="field">
								Name
								<input name="name" value={webhook.name} required />
							</label>
							<label class="field">
								Replace URL (leave blank to keep)
								<input name="url" type="url" placeholder="https://discord.com/api/webhooks/..." />
							</label>
							<label class="check-field">
								<input
									type="checkbox"
									name="enabled"
									value="1"
									checked={webhook.enabled}
								/>
								<span>Enabled</span>
							</label>
							<fieldset class="span-2">
								<legend>Events</legend>
								<div class="check-grid">
									{#each data.events as eventName (eventName)}
										<label class="check-field">
											<input
												type="checkbox"
												name="events"
												value={eventName}
												checked={webhook.events.includes(eventName)}
											/>
											<span>{eventName}</span>
										</label>
									{/each}
								</div>
							</fieldset>
							<div class="span-2 form-actions">
								<button type="submit" class="btn btn-primary btn-sm">Save</button>
							</div>
						</form>

						<div class="webhook-actions">
							<form method="POST" action="?/test" data-testid={`webhook-test-form-${webhook.id}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="webhook_id" value={String(webhook.id)} />
								<button type="submit" class="btn btn-secondary btn-sm">
									<Icon name="send" size={14} />
									Send test
								</button>
							</form>
							<form method="POST" action="?/delete" data-testid={`webhook-delete-form-${webhook.id}`}>
								<input type="hidden" name="csrf_token" value={data.csrfToken} />
								<input type="hidden" name="webhook_id" value={String(webhook.id)} />
								<button type="submit" class="btn btn-danger btn-sm">Delete</button>
							</form>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<section class="panel" aria-labelledby="add-webhook-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="add-webhook-heading" class="panel-title">Add webhook</h2>
			</div>
		</div>
		<form method="POST" action="?/create" class="form-grid" data-testid="webhook-create-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="field">
				Name
				<input name="name" required />
			</label>
			<label class="field">
				Webhook URL
				<input name="url" type="url" required placeholder="https://discord.com/api/webhooks/..." />
			</label>
			<label class="check-field">
				<input type="checkbox" name="enabled" value="1" checked />
				<span>Enabled</span>
			</label>
			<fieldset class="span-2">
				<legend>Events</legend>
				<div class="check-grid">
					{#each data.events as eventName (eventName)}
						<label class="check-field">
							<input
								type="checkbox"
								name="events"
								value={eventName}
								checked={eventName.endsWith('.created') ||
									eventName.endsWith('.updated') ||
									eventName.endsWith('.unbanned') ||
									eventName.endsWith('.deleted')}
							/>
							<span>{eventName}</span>
						</label>
					{/each}
				</div>
			</fieldset>
			<div class="span-2 form-actions">
				<button type="submit" class="btn btn-primary" data-testid="webhook-create-submit">
					Create webhook
				</button>
			</div>
		</form>
	</section>

	<section class="panel" aria-labelledby="delivery-log-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="delivery-log-heading" class="panel-title">Delivery log</h2>
			</div>
		</div>
		{#if data.deliveries.length === 0}
			<p class="empty-state" data-testid="delivery-empty">No deliveries yet.</p>
		{:else}
			<div class="table-wrap">
				<table class="data-table" data-testid="delivery-list">
					<thead>
						<tr>
							<th scope="col">ID</th>
							<th scope="col">Event</th>
							<th scope="col">Status</th>
							<th scope="col">Attempts</th>
							<th scope="col">Error</th>
							<th scope="col">Created</th>
							<th scope="col"><span class="sr-only">Actions</span></th>
						</tr>
					</thead>
					<tbody>
						{#each data.deliveries as delivery (delivery.id)}
							<tr data-testid={`delivery-row-${delivery.id}`}>
								<td class="mono">#{delivery.id}</td>
								<td>{delivery.eventType}</td>
								<td>
									<span class={`status-pill status-${delivery.status}`}>{delivery.status}</span>
								</td>
								<td class="mono">{delivery.attempts}</td>
								<td class="mono">{delivery.lastError ?? ''}</td>
								<td class="mono">{delivery.createdAt.toISOString()}</td>
								<td>
									{#if delivery.status === 'dead_letter' || delivery.status === 'failed'}
										<form method="POST" action="?/replay">
											<input type="hidden" name="csrf_token" value={data.csrfToken} />
											<input type="hidden" name="delivery_id" value={String(delivery.id)} />
											<button type="submit" class="btn btn-secondary btn-sm">Replay</button>
										</form>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</main>
