// Global Vitest setup: keep date math deterministic across CI hosts.
if (!process.env.TZ) process.env.TZ = 'UTC';
