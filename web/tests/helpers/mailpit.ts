/**
 * Mailpit HTTP API helpers for integration tests. Every test uses a unique
 * synthetic `.test` recipient and searches by that recipient so parallel or
 * leftover dev mailbox contents never affect assertions.
 */

import { TEST_SERVICE_PORTS } from './fixture';

export const MAILPIT_HTTP_BASE = `http://127.0.0.1:${TEST_SERVICE_PORTS.mailpitHttp}`;

export interface MailpitMessageSummary {
	ID: string;
	MessageID: string;
	From: { Name: string; Address: string };
	To: Array<{ Name: string; Address: string }>;
	Subject: string;
	Created: string;
	Snippet: string;
}

export interface MailpitMessageDetail extends MailpitMessageSummary {
	Text: string;
	HTML: string;
}

interface MailpitSearchResponse {
	total: number;
	messages: MailpitMessageSummary[];
}

export async function findMailpitMessages(query: string): Promise<MailpitMessageSummary[]> {
	const response = await fetch(
		`${MAILPIT_HTTP_BASE}/api/v1/search?query=${encodeURIComponent(query)}&limit=100`
	);
	if (!response.ok) {
		throw new Error(`Mailpit search failed with status ${response.status}`);
	}
	const body = (await response.json()) as MailpitSearchResponse;
	return Array.isArray(body.messages) ? body.messages : [];
}

export async function messagesTo(address: string): Promise<MailpitMessageSummary[]> {
	return findMailpitMessages(`to:"${address}"`);
}

export async function getMailpitMessage(id: string): Promise<MailpitMessageDetail> {
	const response = await fetch(`${MAILPIT_HTTP_BASE}/api/v1/message/${encodeURIComponent(id)}`);
	if (!response.ok) {
		throw new Error(`Mailpit message fetch failed with status ${response.status}`);
	}
	return (await response.json()) as MailpitMessageDetail;
}

/**
 * Bounded poll for Mailpit ingestion (SMTP acceptance and Mailpit indexing are
 * separate steps). Uses a short poll interval rather than a fixed sleep.
 */
export async function waitForMailpitMessages(
	query: string,
	minimum = 1,
	timeoutMs = 5_000
): Promise<MailpitMessageSummary[]> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const messages = await findMailpitMessages(query);
		if (messages.length >= minimum) return messages;
		if (Date.now() >= deadline) {
			throw new Error(`Expected at least ${minimum} Mailpit message(s) within ${timeoutMs}ms`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

export async function waitForMessagesTo(
	address: string,
	minimum = 1,
	timeoutMs = 5_000
): Promise<MailpitMessageSummary[]> {
	return waitForMailpitMessages(`to:"${address}"`, minimum, timeoutMs);
}

/** Wait until a message to `address` whose subject contains `subjectPart` exists. */
export async function waitForMessageWithSubject(
	address: string,
	subjectPart: string,
	timeoutMs = 5_000
): Promise<MailpitMessageDetail> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const messages = await messagesTo(address);
		const match = messages.find((message) => message.Subject.includes(subjectPart));
		if (match) return getMailpitMessage(match.ID);
		if (Date.now() >= deadline) {
			throw new Error(`Expected Mailpit message with subject containing "${subjectPart}"`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
