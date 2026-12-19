import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../helpers/clock';
import { MemoryRedisClient, RedisUnavailableError, UnavailableRedisClient } from '../../helpers/redis';

describe('Redis test doubles', () => {
	it('expires keys using the injected fake clock', async () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const redis = new MemoryRedisClient({ clock });
		await expect(redis.set('ban:1', 'active', { px: 30_000 })).resolves.toBe('OK');
		await expect(redis.get('ban:1')).resolves.toBe('active');
		await expect(redis.ttl('ban:1')).resolves.toBe(30);
		clock.advanceSeconds(30);
		await expect(redis.get('ban:1')).resolves.toBeNull();
		await expect(redis.ttl('ban:1')).resolves.toBe(-2);
	});

	it('supports nx, incr, expire, del, and ping', async () => {
		const clock = new FakeClock();
		const redis = new MemoryRedisClient({ clock });
		await expect(redis.set('k', '1', { nx: true })).resolves.toBe('OK');
		await expect(redis.set('k', '2', { nx: true })).resolves.toBeNull();
		await expect(redis.incr('counter')).resolves.toBe(1);
		await expect(redis.incr('counter')).resolves.toBe(2);
		await expect(redis.expire('counter', 10)).resolves.toBe(1);
		await expect(redis.ttl('counter')).resolves.toBe(10);
		await expect(redis.del('k', 'counter')).resolves.toBe(2);
		await expect(redis.ping()).resolves.toBe('PONG');
	});

	it('provides an always-failing client for outage tests', async () => {
		const redis = new UnavailableRedisClient();
		const error = await redis.get('x').then(
			() => null,
			(caught: unknown) => caught
		);
		expect(error).toBeInstanceOf(RedisUnavailableError);
		expect((error as RedisUnavailableError).code).toBe('ECONNREFUSED');
		await expect(redis.ping()).rejects.toBeInstanceOf(RedisUnavailableError);
	});
});
