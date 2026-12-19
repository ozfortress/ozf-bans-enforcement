import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { MySqlDatabase } from 'drizzle-orm/mysql-core';
import type { MySql2PreparedQueryHKT, MySql2QueryResultHKT } from 'drizzle-orm/mysql2';

/**
 * Structural database type accepted by services. It covers both a top-level
 * Drizzle mysql2 database (`drizzle({ client })`) and the transaction handle
 * passed to `db.transaction(async (tx) => ...)`, so helpers can run inside or
 * outside a transaction without casts.
 */
export type AppDatabase = MySqlDatabase<
	MySql2QueryResultHKT,
	MySql2PreparedQueryHKT,
	Record<string, never>,
	ExtractTablesWithRelations<Record<string, never>>
>;
