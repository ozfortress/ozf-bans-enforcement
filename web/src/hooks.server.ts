import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { startProductionRuntime } from './lib/server/runtime/bootstrap';

export const init: ServerInit = async () => {
	if (process.env.RUN_STARTUP_RUNTIME === '1' || process.env.RUN_STARTUP_MIGRATIONS === '1') {
		await startProductionRuntime();
	}
};

export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	return response;
};
