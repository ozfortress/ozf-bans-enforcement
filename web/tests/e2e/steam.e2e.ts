import { expect, test } from '@playwright/test';
import { setE2eSetting } from './db';

test.afterEach(async () => {
	await setE2eSetting('config.enablesteamlogin', '0');
});

test('Steam login starts with a 302 to Steam OpenID and sets the state cookie', async ({
	request
}) => {
	await setE2eSetting('config.enablesteamlogin', '1');
	const response = await request.get('/login/steam', {
		maxRedirects: 0,
		failOnStatusCode: false
	});
	expect(response.status()).toBe(302);
	const location = response.headers()['location'] ?? '';
	const target = new URL(location);
	expect(target.origin).toBe('https://steamcommunity.com');
	expect(target.pathname).toBe('/openid/login');
	expect(target.searchParams.get('openid.mode')).toBe('checkid_setup');
	expect(target.searchParams.get('openid.ns')).toBe('http://specs.openid.net/auth/2.0');
	const returnTo = target.searchParams.get('openid.return_to') ?? '';
	expect(returnTo).toContain('/login/steam/callback?state=');
	expect(target.searchParams.get('openid.realm')).toBe('http://127.0.0.1:4173');
	const cookie = response.headers()['set-cookie'] ?? '';
	expect(cookie).toContain('ozf_openid_state=');
	expect(cookie).toContain('Path=/login/steam');
});

test('Steam login disabled redirects internally instead of producing a 500', async ({
	request
}) => {
	await setE2eSetting('config.enablesteamlogin', '0');
	const response = await request.get('/login/steam', {
		maxRedirects: 0,
		failOnStatusCode: false
	});
	expect(response.status()).toBe(303);
	expect(response.headers()['location']).toBe('/login?error=steam_disabled');
});
