<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	type FormResult = { error?: string; code?: string; success?: string; action?: string } | null;
	let { data, form }: Omit<PageProps, 'form'> & { form?: FormResult } = $props();
</script>

<svelte:head>
	<title>Reasons &amp; presets | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Reasons &amp; duration presets</h1>
			<p class="page-subtitle">Configure the options shown when staff create bans and comms blocks.</p>
		</div>
	</header>

	{#if form?.error}
		<p class="alert alert-error" role="alert" data-testid="reasons-error">
			<Icon name="alert" size={17} />
			<span>
				{form.error}
				{#if form.code}<code>{form.code}</code>{/if}
			</span>
		</p>
	{:else if form?.success}
		<p class="alert alert-success" role="status" data-testid="reasons-success">
			<Icon name="check" size={17} />
			<span>{form.success}</span>
		</p>
	{/if}

	<section class="panel" aria-labelledby="ban-reasons-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="ban-reasons-heading" class="panel-title">Ban reasons</h2>
				<p class="panel-note">Labels available to moderation forms. Inactive reasons stay listed but cannot be selected.</p>
			</div>
		</div>

		<div class="catalog-stack">
			{#each data.reasons as reason (reason.id)}
				<form
					method="POST"
					action="?/updateReason"
					class="catalog-form reasons-grid"
					data-testid={`reason-row-${reason.id}`}
				>
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<input type="hidden" name="reason_id" value={String(reason.id)} />
					<label class="field">
						Label
						<input name="label" value={reason.label} />
					</label>
					<label class="field">
						Description
						<input name="description" value={reason.description ?? ''} />
					</label>
					<label class="check-field">
						<input type="checkbox" name="is_active" value="1" checked={reason.isActive} />
						<span>Active</span>
					</label>
					<div class="catalog-actions">
						<button type="submit" class="btn btn-secondary btn-sm">Save</button>
						<button
							type="submit"
							formaction="?/deleteReason"
							class="btn btn-danger btn-sm"
						>
							Delete
						</button>
					</div>
				</form>
			{/each}

			<form
				method="POST"
				action="?/createReason"
				class="catalog-form reasons-grid catalog-create"
				data-testid="reason-create-form"
			>
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Label
					<input name="label" required />
				</label>
				<label class="field">
					Description
					<input name="description" />
				</label>
				<label class="check-field">
					<input type="checkbox" name="is_active" value="1" checked />
					<span>Active</span>
				</label>
				<div class="catalog-actions">
					<button type="submit" class="btn btn-primary btn-sm">
						<Icon name="plus" size={14} />
						Add reason
					</button>
				</div>
			</form>
		</div>
	</section>

	<section class="panel" aria-labelledby="duration-presets-heading">
		<div class="panel-header">
			<div class="panel-heading">
				<h2 id="duration-presets-heading" class="panel-title">Duration presets</h2>
				<p class="panel-note">Named lengths offered in the ban and comms duration picker.</p>
			</div>
		</div>

		<div class="catalog-stack">
			{#each data.presets as preset (preset.id)}
				<form
					method="POST"
					action="?/updatePreset"
					class="catalog-form presets-grid"
					data-testid={`preset-row-${preset.id}`}
				>
					<input type="hidden" name="csrf_token" value={data.csrfToken} />
					<input type="hidden" name="preset_id" value={String(preset.id)} />
					<label class="field">
						Name
						<input name="name" value={preset.name} />
					</label>
					<label class="field">
						Label
						<input name="label" value={preset.label} />
					</label>
					<label class="field">
						Days
						<input
							name="length_amount"
							type="number"
							min="0.01"
							step="any"
							value={String(preset.lengthSeconds / 86400)}
						/>
						<input type="hidden" name="length_unit" value="days" />
					</label>
					<label class="check-field">
						<input type="checkbox" name="is_active" value="1" checked={preset.isActive} />
						<span>Active</span>
					</label>
					<div class="catalog-actions">
						<button type="submit" class="btn btn-secondary btn-sm">Save</button>
						<button
							type="submit"
							formaction="?/deletePreset"
							class="btn btn-danger btn-sm"
						>
							Delete
						</button>
					</div>
				</form>
			{/each}

			<form
				method="POST"
				action="?/createPreset"
				class="catalog-form presets-grid catalog-create"
				data-testid="preset-create-form"
			>
				<input type="hidden" name="csrf_token" value={data.csrfToken} />
				<label class="field">
					Name
					<input name="name" required placeholder="e.g. 2w" />
				</label>
				<label class="field">
					Label
					<input name="label" required placeholder="e.g. 2 weeks" />
				</label>
				<div class="field-row">
					<label class="field">
						Length
						<input name="length_amount" type="number" min="0.01" step="any" required />
					</label>
					<label class="field">
						Unit
						<select name="length_unit">
							<option value="days">Days</option>
							<option value="hours">Hours</option>
							<option value="weeks">Weeks</option>
							<option value="months">Months (30d)</option>
							<option value="years">Years (360d)</option>
						</select>
					</label>
				</div>
				<label class="check-field">
					<input type="checkbox" name="is_active" value="1" checked />
					<span>Active</span>
				</label>
				<div class="catalog-actions">
					<button type="submit" class="btn btn-primary btn-sm">
						<Icon name="plus" size={14} />
						Add preset
					</button>
				</div>
			</form>
		</div>
	</section>
</main>
