import { describe, expect, it } from 'vitest';
import {
	decodeHtmlEntities,
	isSecretSettingKey,
	mapLegacyPermissions,
	mapLegacyRemoval,
	mapLegacyTiming,
	parseLegacyReasonSetting,
	redactErrorSummary
} from '../../../src/lib/server/importer/mapping';

describe('legacy importer pure mapping rules', () => {
	it('decodes HTML entities exactly once', () => {
		const decoded = decodeHtmlEntities('A &amp; B &lt;c&gt; &quot;d&quot; &#39;e&#39; &#x26; &amp;lt;');
		expect(decoded.changed).toBe(true);
		expect(decoded.value).toBe(`A & B <c> "d" 'e' & &lt;`);
		expect(decodeHtmlEntities('plain text').changed).toBe(false);
	});

	it('maps web permission masks including negative/all-web masks and reports unmapped bits', () => {
		const negative = mapLegacyPermissions(-2147483392);
		expect(negative.capabilities).toEqual(
			expect.arrayContaining(['ban.create', 'comm.create', 'ban.import', 'ban.unban.group'])
		);
		expect(negative.isOwner).toBe(false);
		expect(negative.unknownMask).toBe(0);

		const allBits = mapLegacyPermissions(-1);
		expect(allBits.isOwner).toBe(true);
		expect(allBits.capabilities).toEqual(
			expect.arrayContaining(['admin.view', 'settings.manage', 'ban.unban.own'])
		);
		// Server/mod bits and the undefined bit 512 are reported.
		expect(allBits.unknownBits).toEqual(expect.arrayContaining([0x10, 0x40, 0x10_0000, 0x200]));

		const gidOwner = mapLegacyPermissions(0, -1);
		expect(gidOwner.isOwner).toBe(true);
		expect(gidOwner.ownerFromGid).toBe(true);

		const allWeb = mapLegacyPermissions(4294966783);
		expect(allWeb.isOwner).toBe(true);
		// ALL_WEB includes excluded server/mod bits; they are reported, not mapped.
		expect(allWeb.unknownMask).toBe(0xf000f0);
		expect(allWeb.capabilities).not.toContain('server.view');
	});

	it('maps permanent and timed legacy timings without violating strict shape', () => {
		const permanent = mapLegacyTiming({ created: 1_796_083_200, ends: 0, length: 0 });
		expect(permanent).toMatchObject({
			isPermanent: true,
			endsAt: null,
			lengthSeconds: null
		});
		expect(permanent.rules).toContain('permanent_sentinel');

		const sentinelCreated = mapLegacyTiming({ created: 1_796_083_200, ends: 1_796_083_200, length: 0 });
		expect(sentinelCreated.isPermanent).toBe(true);

		const mismatch = mapLegacyTiming({ created: 1000, ends: 5000, length: 100 });
		expect(mismatch.isPermanent).toBe(false);
		expect(mismatch.endsAt?.getTime()).toBe(5_000_000);
		expect(mismatch.lengthSeconds).toBe(100);
		expect(mismatch.rules).toContain('length_ends_mismatch');

		const missingEnds = mapLegacyTiming({ created: 1000, ends: 0, length: 100 });
		expect(missingEnds.endsAt?.getTime()).toBe(1_100_000);
		expect(missingEnds.rules).toContain('length_ends_mismatch');
	});

	it('maps removal types U/D/E, metadata mismatches, and unknown types', () => {
		const createdAt = new Date('2026-12-01T00:00:00.000Z');
		const unbanned = mapLegacyRemoval({
			removeType: 'U',
			removedOn: 1_796_500_000,
			removedBy: 2,
			ureason: 'appeal &amp; accepted',
			createdAt
		});
		expect(unbanned.removalKind).toBe('unbanned');
		expect(unbanned.removedByLegacyAid).toBe(2);
		expect(unbanned.removalReason).toBe('appeal & accepted');

		const deleted = mapLegacyRemoval({
			removeType: 'd',
			removedOn: 1_796_500_000,
			removedBy: 0,
			ureason: null,
			createdAt
		});
		expect(deleted.removalKind).toBe('deleted');
		expect(deleted.removedByLegacyAid).toBeNull();

		const expired = mapLegacyRemoval({
			removeType: 'E',
			removedOn: null,
			removedBy: null,
			ureason: null,
			createdAt
		});
		expect(expired.removedAt).toBeNull();
		expect(expired.removalKind).toBeNull();

		const mismatch = mapLegacyRemoval({
			removeType: null,
			removedOn: 1_796_500_000,
			removedBy: 1,
			ureason: null,
			createdAt
		});
		expect(mismatch.removalKind).toBe('unbanned');
		expect(mismatch.rules).toContain('removal_metadata_mismatch');

		const unknown = mapLegacyRemoval({
			removeType: 'X',
			removedOn: null,
			removedBy: null,
			ureason: null,
			createdAt
		});
		expect(unknown.removedAt).toBeNull();
		expect(unknown.rules).toContain('unknown_remove_type');
	});

	it('parses newline and PHP-serialized legacy reason labels', () => {
		expect(parseLegacyReasonSetting('Alpha\nBeta\n\nGamma')?.labels).toEqual([
			'Alpha',
			'Beta',
			'Gamma'
		]);
		expect(parseLegacyReasonSetting('a:1:{i:0;s:5:"Alpha";}')?.labels).toEqual(['Alpha']);
		expect(parseLegacyReasonSetting('   ')).toBeNull();
	});

	it('identifies secret setting keys and redacts error summaries', () => {
		expect(isSecretSettingKey('smtp.pass')).toBe(true);
		expect(isSecretSettingKey('telemetry.instance_id')).toBe(true);
		expect(isSecretSettingKey('template.title')).toBe(false);
		const summary = redactErrorSummary(
			new Error(
				'connect mysql://user:secret@db.example/ozf failed for owner@example.test 192.0.2.4 $2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De'
			)
		);
		expect(summary).not.toContain('secret');
		expect(summary).not.toContain('owner@example.test');
		expect(summary).not.toContain('192.0.2.4');
		expect(summary).not.toContain('$2y$');
	});
});
