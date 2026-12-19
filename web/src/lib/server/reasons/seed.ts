import type { AppDatabase } from '../database';
import { banReasons, durationPresets } from '../db/schema';
import { DEFAULT_BAN_REASON_LABELS, DEFAULT_DURATION_PRESETS } from '../settings/defaults';

/**
 * Idempotent default seed for ban reasons and duration presets. Mirrors the
 * migrator seed (8 legacy labels, 7 timed presets; permanent is a mode).
 */
export async function seedDefaultBanReasonsAndPresets(db: AppDatabase): Promise<number> {
	let inserted = 0;
	let position = 0;
	for (const label of DEFAULT_BAN_REASON_LABELS) {
		position += 1;
		const result = await db
			.insert(banReasons)
			.ignore()
			.values({
				label,
				description: null,
				isActive: true,
				position
			});
		const header = Array.isArray(result) ? result[0] : result;
		inserted += Number((header as { affectedRows?: number }).affectedRows ?? 0);
	}
	position = 0;
	for (const preset of DEFAULT_DURATION_PRESETS) {
		position += 1;
		const result = await db
			.insert(durationPresets)
			.ignore()
			.values({
				name: preset.name,
				label: preset.label,
				lengthSeconds: preset.lengthSeconds,
				isActive: true,
				position
			});
		const header = Array.isArray(result) ? result[0] : result;
		inserted += Number((header as { affectedRows?: number }).affectedRows ?? 0);
	}
	return inserted;
}
