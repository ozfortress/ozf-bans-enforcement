<script lang="ts">
	import type { Snippet } from 'svelte';

	type PublicSection = 'home' | 'bans' | 'api' | 'login' | 'recovery' | 'logout';

	interface Props {
		active?: PublicSection;
		children: Snippet;
	}

	let { active = 'home', children }: Props = $props();
</script>

<div class="public-shell">
	<header class="site-header">
		<div class="site-header-inner">
			<a href="/" class="brand-lockup" aria-label="ozfortress bans home">
				<img
					src="/brand/ozfortress-full-mono.svg"
					alt="ozfortress"
					class="brand-wordmark brand-wordmark-light"
				/>
				<img
					src="/brand/ozfortress-full.svg"
					alt="ozfortress"
					class="brand-wordmark brand-wordmark-dark"
				/>
				<span class="brand-sub">bans</span>
			</a>
			<nav class="site-nav" aria-label="Public navigation">
				<a
					href="/bans"
					class:active={active === 'bans'}
					aria-current={active === 'bans' ? 'page' : undefined}
					data-testid="public-nav-bans"
				>
					Ban list
				</a>
				<a
					href="/api"
					class:active={active === 'api'}
					aria-current={active === 'api' ? 'page' : undefined}
					data-testid="public-nav-api"
				>
					API
				</a>
				<a
					href="/login"
					class="site-nav-staff"
					class:active={active === 'login'}
					aria-current={active === 'login' ? 'page' : undefined}
					data-testid="public-nav-staff"
				>
					Staff login
				</a>
			</nav>
		</div>
	</header>

	<main class="site-main">
		{@render children()}
	</main>

	<footer class="site-footer">
		<div class="site-footer-inner">
			<span>ozfortress bans</span>
			<span class="site-footer-links">
				<a href="/bans">Ban list</a>
				<a href="/api">API</a>
				<a href="/login">Staff login</a>
			</span>
		</div>
	</footer>
</div>
