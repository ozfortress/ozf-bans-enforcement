<script lang="ts">
	interface Props {
		name: string;
		size?: number;
		strokeWidth?: number;
		class?: string;
	}
	let { name, size = 18, strokeWidth = 1.75, class: className = '' }: Props = $props();

	const icons: Record<string, string[]> = {
		dashboard: [
			'M3 3h7v7H3z',
			'M14 3h7v7h-7z',
			'M14 14h7v7h-7z',
			'M3 14h7v7H3z'
		],
		ban: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'm5.6 5.6 12.8 12.8'],
		comms: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z'],
		users: [
			'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
			'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
			'M22 21v-2a4 4 0 0 0-3-3.87',
			'M16 3.13a4 4 0 0 1 0 7.75'
		],
		user: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
		settings: [
			'M4 6h10',
			'M18 6h2',
			'M4 12h2',
			'M10 12h10',
			'M4 18h10',
			'M18 18h2',
			'M14 4v4',
			'M6 10v4',
			'M14 16v4'
		],
		tag: ['M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z', 'M7 7h.01'],
		send: ['m22 2-7 20-4-9-9-4Z', 'M22 2 11 13'],
		history: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
		key: ['M21 2 15 8', 'M18 5l3 3', 'M11.5 11.5a4 4 0 1 1-5.66 5.66 4 4 0 0 1 5.66-5.66Z'],
		logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
		menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
		close: ['M18 6 6 18', 'm6 6 12 12'],
		sun: ['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm19.07 4.93-1.41 1.41', 'm6.34 17.66-1.41 1.41'],
		moon: ['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z'],
		monitor: ['M3 4h18v12H3z', 'M8 20h8', 'M12 16v4'],
		'chevron-right': ['m9 18 6-6-6-6'],
		'chevron-down': ['m6 9 6 6 6-6'],
		'arrow-left': ['m12 19-7-7 7-7', 'M19 12H5'],
		'arrow-right': ['M5 12h14', 'm12 5 7 7-7 7'],
		plus: ['M12 5v14', 'M5 12h14'],
		search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'm21 21-4.35-4.35'],
		copy: [
			'M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2Z',
			'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'
		],
		external: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14 21 3'],
		check: ['m20 6-11 11-5-5'],
		alert: ['m10.3 3.9-8.1 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0Z', 'M12 9v4', 'M12 17h.01'],
		info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 11v5', 'M12 8h.01'],
		shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z'],
		clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7v5l3 2']
	};
</script>

<svg
	class={`icon ${className}`}
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width={strokeWidth}
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	{#each icons[name] ?? [] as path}
		<path d={path} />
	{/each}
</svg>
