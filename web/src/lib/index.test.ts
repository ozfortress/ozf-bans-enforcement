import { describe, expect, it } from 'vitest';
import { SUITE_NAME } from './index';

describe('suite baseline', () => {
	it('exposes the suite name', () => {
		expect(SUITE_NAME).toBe('ozfortress bans suite');
	});
});
