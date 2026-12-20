export function moderationFormInput(formData: FormData): Record<string, unknown> {
	return {
		targetType: formData.get('target_type'),
		steamId: formData.get('steam_id'),
		playerIp: formData.get('player_ip'),
		playerName: formData.get('player_name'),
		commType: formData.get('comm_type'),
		reasonId: formData.get('reason_id'),
		reason: formData.get('reason'),
		durationMode: formData.get('duration_mode'),
		presetId: formData.get('preset_id'),
		customAmount: formData.get('custom_amount'),
		customUnit: formData.get('custom_unit'),
		endsAtLocal: formData.get('ends_at_local'),
		source: formData.get('source'),
		adminIp: formData.get('admin_ip')
	};
}
