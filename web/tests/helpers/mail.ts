/**
 * Deterministic scheduler for MailQueue tests. Callbacks are captured and run
 * only when the test advances its FakeClock and invokes `runDue()` or calls
 * `queue.processDue()` directly; no real timers or sleeps are involved.
 */

import type { MailQueueScheduler } from '../../src/lib/server/mail/queue';

export interface ScheduledTask {
	delayMs: number;
	task: () => void;
}

export class ManualMailScheduler implements MailQueueScheduler {
	readonly tasks: ScheduledTask[] = [];

	schedule(delayMs: number, task: () => void): () => void {
		const entry: ScheduledTask = { delayMs, task };
		this.tasks.push(entry);
		return () => {
			const index = this.tasks.indexOf(entry);
			if (index >= 0) this.tasks.splice(index, 1);
		};
	}

	/** Execute and remove all currently scheduled callbacks. */
	runDue(): number {
		const tasks = this.tasks.splice(0);
		for (const entry of tasks) entry.task();
		return tasks.length;
	}

	clear(): void {
		this.tasks.length = 0;
	}
}
