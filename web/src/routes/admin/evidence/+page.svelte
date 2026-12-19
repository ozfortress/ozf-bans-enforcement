<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	function formatBytes(bytes: number | null): string {
		if (bytes === null) return 'unknown size';
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
	}
</script>

<svelte:head>
	<title>Demo evidence | ozfortress bans</title>
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-4xl flex-col gap-6 px-6 py-12">
	<header class="space-y-1">
		<h1 class="text-3xl font-semibold tracking-tight" data-testid="evidence-heading">Demo evidence</h1>
		<p class="text-sm text-slate-600">
			Signed in as {data.profile.username}. Files are stored privately and downloaded only by
			authorized admins.
		</p>
		<p class="text-sm">
			<a href="/admin" class="font-medium text-sky-700 underline">Back to admin</a>
		</p>
	</header>

	{#if form?.error}
		<p
			class="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
			role="alert"
			data-testid="evidence-error"
		>
			{form.error}
		</p>
	{:else if form?.success}
		<p
			class="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
			role="status"
			data-testid="evidence-success"
		>
			{form.success}
		</p>
	{/if}

	<section class="rounded border border-slate-200 p-4" aria-labelledby="evidence-upload-heading">
		<h2 id="evidence-upload-heading" class="text-lg font-semibold">Upload evidence</h2>
		<p class="mb-3 text-sm text-slate-600">
			Allowed: .dem, .zip, .gz, .bz2 up to 50 MB. HTML, SVG, scripts, and executables are
			rejected.
		</p>
		<form method="POST" action="?/upload" enctype="multipart/form-data" class="flex flex-col gap-3" data-testid="evidence-upload-form">
			<input type="hidden" name="csrf_token" value={data.csrfToken} />
			<label class="flex flex-col gap-1 text-sm font-medium">
				File
				<input
					type="file"
					name="file"
					required
					class="rounded border border-slate-300 px-3 py-2 text-sm"
					data-testid="evidence-file-input"
				/>
			</label>
			<div class="grid gap-3 sm:grid-cols-2">
				<label class="flex flex-col gap-1 text-sm font-medium">
					Ban ID (optional)
					<input
						type="number"
						name="ban_id"
						min="1"
						class="rounded border border-slate-300 px-3 py-2 text-sm"
						data-testid="evidence-ban-id"
					/>
				</label>
				<label class="flex flex-col gap-1 text-sm font-medium">
					Submission ID (optional)
					<input
						type="number"
						name="submission_id"
						min="1"
						class="rounded border border-slate-300 px-3 py-2 text-sm"
						data-testid="evidence-submission-id"
					/>
				</label>
			</div>
			<div>
				<button
					type="submit"
					class="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
					data-testid="evidence-upload-submit"
				>
					Upload demo
				</button>
			</div>
		</form>
	</section>

	<section class="rounded border border-slate-200 p-4" aria-labelledby="evidence-list-heading">
		<h2 id="evidence-list-heading" class="text-lg font-semibold">Stored evidence</h2>
		{#if data.demos.length === 0}
			<p class="text-sm text-slate-600" data-testid="evidence-empty">No demo evidence uploaded yet.</p>
		{:else}
			<div class="overflow-x-auto">
				<table class="w-full text-left text-sm" data-testid="evidence-table">
					<thead>
						<tr class="border-b border-slate-200">
							<th class="py-2 pr-3">Original file</th>
							<th class="py-2 pr-3">Size</th>
							<th class="py-2 pr-3">SHA-256</th>
							<th class="py-2 pr-3">Uploaded by</th>
							<th class="py-2 pr-3">Actions</th>
						</tr>
					</thead>
					<tbody>
						{#each data.demos as demo (demo.id)}
							<tr class="border-b border-slate-100" data-testid={`evidence-row-${demo.id}`}>
								<td class="py-2 pr-3 break-all">{demo.originalFilename}</td>
								<td class="py-2 pr-3 whitespace-nowrap">{formatBytes(demo.sizeBytes)}</td>
								<td class="py-2 pr-3 font-mono text-xs break-all">{demo.sha256 ?? 'unavailable'}</td>
								<td class="py-2 pr-3">{demo.uploaderName ?? 'legacy import'}</td>
								<td class="py-2 pr-3">
									{#if demo.canDownload}
										<a
											href={`/api/evidence/${demo.id}/download`}
											class="font-medium text-sky-700 underline"
											data-testid={`evidence-download-${demo.id}`}
										>
											Download
										</a>
									{/if}
									{#if demo.canRemove}
										<form method="POST" action="?/remove" class="mt-2 flex flex-col gap-1" data-testid={`evidence-remove-form-${demo.id}`}>
											<input type="hidden" name="csrf_token" value={data.csrfToken} />
											<input type="hidden" name="demo_id" value={demo.id} />
											<input
												type="text"
												name="removal_reason"
												placeholder="Removal reason"
												class="rounded border border-slate-300 px-2 py-1 text-xs"
												data-testid={`evidence-remove-reason-${demo.id}`}
											/>
											<button
												type="submit"
												class="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700"
												data-testid={`evidence-remove-${demo.id}`}
											>
												Remove
											</button>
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
