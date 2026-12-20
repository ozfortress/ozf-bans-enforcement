<script lang="ts">
	interface Props {
		size?: number;
		class?: string;
	}
	let { size = 38, class: className = '' }: Props = $props();
</script>

<svg class={`brand-mark ${className}`} width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
	<rect x="2" y="2" width="44" height="44" rx="12" fill="#e5542b" />
	<path
		d="M30.4 12.6a14 14 0 1 0 5.3 16.7"
		fill="none"
		stroke="#10161c"
		stroke-width="4.5"
		stroke-linecap="round"
	/>
	<path d="M12.5 35.5 35.5 12.5" fill="none" stroke="#10161c" stroke-width="4.5" stroke-linecap="square" />
	<circle cx="24" cy="24" r="3.2" fill="#10161c" />
</svg>
