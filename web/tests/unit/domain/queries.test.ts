import { describe, expect, it } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import {
	ACTIVE_RECORD_SQL,
	BAN_PRECEDENCE_SQL,
	activeBanCondition,
	activeCommsCondition,
	activeRecordCondition,
	banPrecedenceOrder,
	commsPrecedenceOrder
} from '../../../src/lib/server/domain';
import { bans, comms } from '../../../src/lib/server/db/schema';

const dialect = new MySqlDialect();
const NOW = new Date('2026-12-19T00:00:00.000Z');

describe('active query helpers (SQL generation)', () => {
	it('documents the frozen SQL fragments', () => {
		expect(ACTIVE_RECORD_SQL).toBe('removed_at IS NULL AND (is_permanent = 1 OR ends_at > ?)');
		expect(BAN_PRECEDENCE_SQL).toBe('is_permanent DESC, created_at DESC, id DESC');
	});

	it('builds the active ban predicate with removed_at IS NULL and permanent-or-future', () => {
		const query = dialect.sqlToQuery(activeBanCondition(NOW));
		const sql = query.sql.replace(/\s+/g, ' ').trim();
		expect(sql).toContain('`bans`.`removed_at` is null');
		expect(sql).toContain('`bans`.`is_permanent`');
		expect(sql).toContain('`bans`.`ends_at`');
		expect(sql).toMatch(/ or /i);
		expect(query.params).toContain('2026-12-19 00:00:00.000');
		expect(query.params).toContain(true);
	});

	it('builds the active comms predicate for the comms table', () => {
		const query = dialect.sqlToQuery(activeCommsCondition(NOW));
		const sql = query.sql.replace(/\s+/g, ' ').trim();
		expect(sql).toContain('`comms`.`removed_at` is null');
		expect(sql).toContain('`comms`.`is_permanent`');
		expect(sql).toContain('`comms`.`ends_at`');
		expect(query.params).toContain('2026-12-19 00:00:00.000');
	});

	it('builds a generic active condition for any compatible columns', () => {
		const query = dialect.sqlToQuery(
			activeRecordCondition(
				{ removedAt: bans.removedAt, isPermanent: bans.isPermanent, endsAt: bans.endsAt },
				NOW
			)
		);
		expect(query.sql).toContain('`bans`.`removed_at` is null');
	});

	it('builds deterministic precedence order terms', () => {
		const banOrder = banPrecedenceOrder();
		expect(banOrder).toHaveLength(3);
		const banSql = banOrder
			.map((term) => dialect.sqlToQuery(term).sql)
			.join(', ')
			.toLowerCase();
		expect(banSql).toBe(
			'`bans`.`is_permanent` desc, `bans`.`created_at` desc, `bans`.`id` desc'
		);

		const commsSql = commsPrecedenceOrder()
			.map((term) => dialect.sqlToQuery(term).sql)
			.join(', ')
			.toLowerCase();
		expect(commsSql).toBe(
			'`comms`.`is_permanent` desc, `comms`.`created_at` desc, `comms`.`id` desc'
		);
	});

	it('rejects an invalid now value', () => {
		expect(() => activeBanCondition(new Date(Number.NaN))).toThrow(TypeError);
	});
});
