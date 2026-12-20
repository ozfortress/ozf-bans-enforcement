<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import PublicShell from '#lib/components/PublicShell.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>API | ozfortress bans</title>
</svelte:head>

<PublicShell active="api">
	<header class="site-heading">
		<div>
			<h1 class="site-title" data-testid="api-heading">Ban-check API</h1>
			<p class="site-lead">
				Public read-only API for checking active bans and comms. No API keys or registration.
			</p>
		</div>
		<span class="api-version">v1</span>
	</header>

	<div class="api-layout">
		<div class="api-content">
			<section class="panel" aria-labelledby="api-endpoint-heading">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 id="api-endpoint-heading" class="panel-title">Check a player</h2>
						<p class="panel-note">
							Send one identity selector. Values are validated and canonicalized before lookup.
						</p>
					</div>
				</div>
				<div class="endpoint-line" data-testid="api-endpoint">
					<span class="endpoint-method">GET</span>
					<code>/api/v1/bans/check</code>
				</div>
				<div class="api-params">
					<code>?steamid=…</code>
					<span>or</span>
					<code>?ip=…</code>
				</div>

				<div class="table-wrap api-table-wrap">
					<table class="data-table" data-testid="api-params-table">
						<thead>
							<tr>
								<th scope="col">Parameter</th>
								<th scope="col">Accepted forms</th>
								<th scope="col">Returns</th>
							</tr>
						</thead>
						<tbody>
							<tr>
								<td class="mono">steamid</td>
								<td>Steam2, Steam3, or Steam64</td>
								<td>Highest-precedence active ban and all active comms</td>
							</tr>
							<tr>
								<td class="mono">ip</td>
								<td>IPv4 or IPv6 literal</td>
								<td>Active IP-target ban only; comms is empty</td>
							</tr>
						</tbody>
					</table>
				</div>
				<p class="panel-note api-footnote">
					Supply exactly one parameter. Missing, repeated, ambiguous, or malformed input returns
					HTTP 400 with an error code.
				</p>
			</section>

			<section class="panel" aria-labelledby="api-example-heading">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 id="api-example-heading" class="panel-title">Example</h2>
					</div>
				</div>
				<p class="section-label">Request</p>
				<pre class="code-block"><code>curl "https://bans.sterling.rsl.tf/api/v1/bans/check?steamid=STEAM_0:0:123456"</code></pre>
				<p class="section-label">Response</p>
				<pre class="code-block"><code>{`{
  "schemaVersion": 1,
  "checkedAt": "2026-12-19T00:00:00.000Z",
  "query": { "type": "steamid", "value": "76561198860265728" },
  "banned": true,
  "ban": {
    "id": 42,
    "playerName": "Synthetic Player",
    "reason": "Permanent OZF Ban",
    "createdAt": "2026-12-01T00:00:00.000Z",
    "expiresAt": null,
    "permanent": true
  },
  "commsBanned": false,
  "comms": []
}`}</code></pre>
				<p class="panel-note">
					No match returns <code>banned: false</code> and <code>ban: null</code>. The response
					shape is frozen for v1 and never includes moderator identity, stored IP metadata,
					email, notes, comments, or settings.
				</p>
			</section>

			<section class="panel" aria-labelledby="api-limits-heading">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 id="api-limits-heading" class="panel-title">Limits &amp; behaviour</h2>
					</div>
				</div>
				<dl class="api-detail-list">
					<div>
						<dt>Rate limit</dt>
						<dd>{data.rateLimit} requests per minute per client IP; HTTP 429 with <code>Retry-After</code> when exceeded.</dd>
					</div>
					<div>
						<dt>Cache</dt>
						<dd>{data.cacheTtl > 0 ? `${data.cacheTtl} second Redis cache` : 'Cache disabled'} with <code>X-Cache: HIT|MISS|BYPASS</code>.</dd>
					</div>
					<div>
						<dt>Limit headers</dt>
						<dd><code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code>, and <code>X-RateLimit-Reset</code> on every response.</dd>
					</div>
					<div>
						<dt>Active means</dt>
						<dd>Not removed, and either permanent or ending after the current UTC instant.</dd>
					</div>
					<div>
						<dt>Errors</dt>
						<dd>JSON <code>{`{ "error": { "code", "message" } }`}</code> with stable codes.</dd>
					</div>
				</dl>
			</section>
		</div>

		<aside class="api-side" aria-label="API resources">
			<section class="panel">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 class="panel-title">At a glance</h2>
					</div>
				</div>
				<dl class="api-facts">
					<div><dt>Format</dt><dd>JSON</dd></div>
					<div><dt>Authentication</dt><dd>None</dd></div>
					<div><dt>Method</dt><dd class="mono">GET</dd></div>
					<div><dt>Rate limit</dt><dd>{data.rateLimit}/min</dd></div>
					<div><dt>Cache</dt><dd>{data.cacheTtl > 0 ? `${data.cacheTtl}s` : 'Off'}</dd></div>
				</dl>
				<a href="/openapi.json" class="btn btn-primary btn-block" data-testid="api-openapi-link">
					OpenAPI 3.1 spec
					<Icon name="arrow-right" size={15} />
				</a>
				<a href="/bans" class="btn btn-secondary btn-block">Public ban list</a>
			</section>

			<section class="panel">
				<div class="panel-header">
					<div class="panel-heading">
						<h2 class="panel-title">Use it from a server</h2>
					</div>
				</div>
				<p class="panel-note">
					The Ozfortress enforcement plugin and other server tools can call this endpoint
					directly over HTTPS. No server registration or database access is required.
				</p>
			</section>
		</aside>
	</div>
</PublicShell>
