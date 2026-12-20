<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	interface ModuleCard {
		href: string;
		title: string;
		description: string;
		icon: string;
	}

	const modules = $derived.by((): ModuleCard[] => {
		const list: Array<ModuleCard | false> = [
			data.menu.bans && {
				href: '/admin/bans',
				title: 'Bans',
				description: 'Review, create, edit, unban, and reapply player bans.',
				icon: 'ban'
			},
			data.menu.bans && {
				href: '/admin/comms',
				title: 'Comms',
				description: 'Manage mute, gag, and silence blocks.',
				icon: 'comms'
			},
			data.menu.admins && {
				href: '/admin/admins',
				title: 'Admins',
				description: 'Create accounts, reset credentials, and manage staff access.',
				icon: 'user'
			},
			data.menu.groups && {
				href: '/admin/groups',
				title: 'Admin groups',
				description: 'Group staff and assign capabilities by role.',
				icon: 'users'
			},
			data.menu.settings && {
				href: '/admin/settings',
				title: 'Settings',
				description: 'Site, display, login, rate limit, and cache controls.',
				icon: 'settings'
			},
			data.menu.settings && {
				href: '/admin/reasons',
				title: 'Reasons & presets',
				description: 'Manage ban reasons and duration presets used by moderation forms.',
				icon: 'tag'
			},
			data.menu.settings && {
				href: '/admin/discord',
				title: 'Discord webhooks',
				description: 'Configure delivery events and inspect the delivery log.',
				icon: 'send'
			},
			data.menu.audit && {
				href: '/admin/audit',
				title: 'Audit log',
				description: 'Search staff actions and denied attempts.',
				icon: 'history'
			},
			data.menu.owner && {
				href: '/admin/owner',
				title: 'Owner tools',
				description: 'Owner-only workspace and escalation controls.',
				icon: 'key'
			}
		];
		return list.filter((item): item is ModuleCard => item !== false);
	});
</script>

<svelte:head>
	<title>Admin | ozfortress bans</title>
</svelte:head>

<main class="page">
	<header class="page-header">
		<div class="page-header-copy">
			<h1 class="page-title">Admin</h1>
			<p class="page-subtitle">Staff-only moderation workspace for ozfortress.</p>
		</div>
	</header>

	<section class="identity-strip" aria-label="Signed in staff">
		<div class="identity-main">
			<span class="identity-avatar" aria-hidden="true">{data.profile.username.slice(0, 1).toUpperCase()}</span>
			<div>
				<p class="identity-name" data-testid="admin-welcome">Signed in as {data.profile.username}.</p>
				<p class="identity-note">
					This panel is for ozfortress staff only. Public submissions, appeals, and comments
					are disabled.
				</p>
			</div>
		</div>
		<span class="landing-status">{data.profile.isOwner ? 'Owner access' : 'Staff access'}</span>
	</section>

	{#if modules.length > 0}
		<section aria-label="Staff workspaces">
			<div class="module-grid">
				{#each modules as item (item.href)}
					<a href={item.href} class="module-card">
						<span class="module-icon"><Icon name={item.icon} size={17} /></span>
						<span class="module-copy">
							<strong>{item.title}</strong>
							<small>{item.description}</small>
						</span>
						<Icon name="chevron-right" size={16} class="module-arrow" />
					</a>
				{/each}
			</div>
		</section>
	{/if}
</main>
