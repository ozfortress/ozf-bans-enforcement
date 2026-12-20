<script lang="ts">
	import './layout.css';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import favicon from '#lib/assets/favicon.svg';
	import Icon from '#lib/components/Icon.svelte';
	import BrandMark from '#lib/components/BrandMark.svelte';
	import type { LayoutProps } from './$types';

	interface NavItem {
		href: string;
		label: string;
		icon: string;
		testid?: string;
	}

	type ThemeMode = 'system' | 'light' | 'dark';

	let { data, children }: LayoutProps = $props();
	let navOpen = $state(false);
	let theme = $state<ThemeMode>('system');

	const shell = $derived(data.shell);
	const path = $derived(page.url.pathname);
	const inApp = $derived(
		Boolean(shell) &&
			(path === '/admin' ||
				path.startsWith('/admin/') ||
				path === '/account' ||
				path.startsWith('/account/'))
	);

	const navGroups = $derived.by((): Array<{ label: string; items: NavItem[] }> => {
		if (!shell) return [];
		const canAdmin =
			shell.nav.bans ||
			shell.nav.comms ||
			shell.nav.admins ||
			shell.nav.groups ||
			shell.nav.settings ||
			shell.nav.audit ||
			shell.nav.owner;
		const groups: Array<{ label: string; items: Array<NavItem | false> }> = [
			{
				label: 'Workspace',
				items: [
					canAdmin && {
						href: '/admin',
						label: 'Overview',
						icon: 'dashboard'
					}
				]
			},
			{
				label: 'Moderation',
				items: [
					shell.nav.bans && {
						href: '/admin/bans',
						label: 'Bans',
						icon: 'ban',
						testid: 'menu-bans'
					},
					shell.nav.comms && {
						href: '/admin/comms',
						label: 'Comms',
						icon: 'comms',
						testid: 'menu-comms'
					}
				]
			},
			{
				label: 'People',
				items: [
					shell.nav.admins && {
						href: '/admin/admins',
						label: 'Admins',
						icon: 'user',
						testid: 'menu-admins'
					},
					shell.nav.groups && {
						href: '/admin/groups',
						label: 'Admin groups',
						icon: 'users',
						testid: 'menu-groups'
					}
				]
			},
			{
				label: 'Configure',
				items: [
					shell.nav.settings && {
						href: '/admin/settings',
						label: 'Settings',
						icon: 'settings',
						testid: 'menu-settings'
					},
					shell.nav.settings && {
						href: '/admin/reasons',
						label: 'Reasons & presets',
						icon: 'tag'
					},
					shell.nav.settings && {
						href: '/admin/discord',
						label: 'Discord webhooks',
						icon: 'send'
					}
				]
			},
			{
				label: 'Oversight',
				items: [
					shell.nav.audit && {
						href: '/admin/audit',
						label: 'Audit log',
						icon: 'history',
						testid: 'menu-audit'
					},
					shell.nav.owner && {
						href: '/admin/owner',
						label: 'Owner tools',
						icon: 'key',
						testid: 'menu-owner'
					}
				]
			}
		];
		return groups
			.map((group) => ({
				label: group.label,
				items: group.items.filter((item): item is NavItem => item !== false)
			}))
			.filter((group) => group.items.length > 0);
	});

	const hasAdminAccess = $derived(navGroups.length > 0);

	const themeLabel = $derived(
		theme === 'system' ? 'System theme' : theme === 'light' ? 'Light theme' : 'Dark theme'
	);
	const themeIcon = $derived(
		theme === 'system' ? 'monitor' : theme === 'light' ? 'sun' : 'moon'
	);

	function isActive(href: string): boolean {
		if (href === '/admin') return path === '/admin';
		return path === href || path.startsWith(`${href}/`);
	}

	function applyTheme(next: ThemeMode): void {
		theme = next;
		if (next === 'system') {
			localStorage.removeItem('ozf-theme');
			document.documentElement.removeAttribute('data-theme');
		} else {
			localStorage.setItem('ozf-theme', next);
			document.documentElement.dataset.theme = next;
		}
	}

	function cycleTheme(): void {
		const order: ThemeMode[] = ['system', 'light', 'dark'];
		const index = order.indexOf(theme);
		applyTheme(order[(index + 1) % order.length]);
	}

	onMount(() => {
		const saved = localStorage.getItem('ozf-theme');
		if (saved === 'light' || saved === 'dark') theme = saved;
	});

	$effect(() => {
		path;
		navOpen = false;
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<meta name="theme-color" content="#121921" />
	<title>ozfortress bans</title>
</svelte:head>

{#if inApp && shell}
	<a class="skip-link" href="#app-main">Skip to content</a>
	<div class="app-frame">
		<aside class="rail">
			<div class="rail-head">
				<a
					href={hasAdminAccess ? '/admin' : '/account'}
					class="brand-lockup"
					aria-label="ozfortress bans — staff panel"
				>
					<BrandMark size={38} />
					<span class="brand-copy">
						<span class="brand-name">ozfortress</span>
						<span class="brand-sub">bans // control</span>
					</span>
				</a>
				<button
					type="button"
					class="rail-toggle"
					aria-expanded={navOpen}
					aria-controls="staff-nav"
					aria-label={navOpen ? 'Close staff navigation' : 'Open staff navigation'}
					onclick={() => (navOpen = !navOpen)}
				>
					<Icon name={navOpen ? 'close' : 'menu'} size={20} />
				</button>
			</div>

			<div class="rail-body" class:open={navOpen} id="staff-nav">
				<nav class="rail-nav" aria-label="Staff navigation">
					{#each navGroups as group (group.label)}
						<div class="nav-group">
							<p class="nav-label">{group.label}</p>
							<ul class="nav-list">
								{#each group.items as item (item.href)}
									<li>
										<a
											href={item.href}
											class="nav-link"
											class:active={isActive(item.href)}
											aria-current={isActive(item.href) ? 'page' : undefined}
											data-testid={item.testid}
											onclick={() => (navOpen = false)}
										>
											<Icon name={item.icon} size={17} />
											<span>{item.label}</span>
											<Icon name="chevron-right" size={14} class="nav-chevron" />
										</a>
									</li>
								{/each}
							</ul>
						</div>
					{/each}
				</nav>

				<div class="rail-foot">
					<a href="/account" class="rail-viewer" onclick={() => (navOpen = false)}>
						<span class="viewer-avatar" aria-hidden="true">{shell.viewer.username.slice(0, 1).toUpperCase()}</span>
						<span class="viewer-copy">
							<span class="viewer-name">{shell.viewer.username}</span>
							<span class="viewer-role">{shell.viewer.isOwner ? 'Owner' : 'Staff'}</span>
						</span>
					</a>
					<div class="rail-tools">
						<a href="/account" class="rail-link" onclick={() => (navOpen = false)}>Your account</a>
						<button
							type="button"
							class="rail-link theme-switch"
							aria-label={`${themeLabel}. Change theme`}
							title={themeLabel}
							onclick={cycleTheme}
						>
							<Icon name={themeIcon} size={15} />
							<span>{theme === 'system' ? 'System' : theme === 'light' ? 'Light' : 'Dark'}</span>
						</button>
					</div>
					<form method="POST" action="/logout">
						<input type="hidden" name="csrf_token" value={shell.csrfToken} />
						<button type="submit" class="rail-logout" data-testid="logout-button">
							<Icon name="logout" size={15} />
							<span>Log out</span>
						</button>
					</form>
				</div>
			</div>
		</aside>

		<div id="app-main" class="app-content" tabindex="-1">
			{@render children()}
		</div>
	</div>
{:else}
	<div class="public-frame">
		{@render children()}
	</div>
{/if}
