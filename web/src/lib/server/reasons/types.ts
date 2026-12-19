import type { banReasons, durationPresets } from '../db/schema';

export type BanReasonsRow = typeof banReasons.$inferSelect;
export type DurationPresetRow = typeof durationPresets.$inferSelect;
