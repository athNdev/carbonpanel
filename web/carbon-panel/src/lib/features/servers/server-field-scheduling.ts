// SPDX-License-Identifier: MPL-2.0

/**
 * OSS-511: the typed Server-patch schedule seam.
 *
 * The Stable 2.2 design stages stop-only Overview edits through a typed Server
 * patch that is separate from the ServerConfig payload keys. OSS-510 owns that
 * generated contract. Until it is published this adapter stays explicitly
 * unavailable: the editor never guesses a proto field or an RPC name, and it
 * never falls back to an immediate `UpdateServer` that could recreate the
 * container behind the operator's back.
 *
 * Tests install a typed fixture adapter with `setServerFieldSchedulingAdapter`.
 * The OSS-510 integration replaces only the default adapter (or injects one at
 * startup) once the generated request/response types exist.
 */

import type { ServerScheduleIntent } from './server-edit-intent';
import type { ScheduleWindowDraft } from './schedule-window';

export interface ServerFieldStageOptions {
	readonly window: ScheduleWindowDraft;
	/** The open batch the operator reviewed; empty when no batch exists. */
	readonly expectedBatchId: string;
	readonly expectedRevision: number;
	/** Dialog/bar-owned failure copy opts out of an extra interceptor toast. */
	readonly silent?: boolean;
}

export interface ServerFieldStageResult {
	readonly batchId: string;
	readonly revision: number;
}

export interface ServerFieldSchedulingAdapter {
	readonly available: boolean;
	stage(
		intent: ServerScheduleIntent,
		options: ServerFieldStageOptions
	): Promise<ServerFieldStageResult>;
}

/** A refusal the UI can show verbatim; it is not an RPC failure. */
export class ServerFieldSchedulingUnavailableError extends Error {
	constructor(message = 'Scheduling server runtime changes is not available in this build yet.') {
		super(message);
		this.name = 'ServerFieldSchedulingUnavailableError';
	}
}

const unavailableAdapter: ServerFieldSchedulingAdapter = {
	available: false,
	async stage(): Promise<ServerFieldStageResult> {
		throw new ServerFieldSchedulingUnavailableError();
	}
};

let adapter: ServerFieldSchedulingAdapter = unavailableAdapter;

/** The active adapter. Components read `available` before exposing an action. */
export function serverFieldScheduling(): ServerFieldSchedulingAdapter {
	return adapter;
}

/** Test/OSS-510 integration seam. */
export function setServerFieldSchedulingAdapter(next: ServerFieldSchedulingAdapter): void {
	adapter = next;
}

export function resetServerFieldSchedulingAdapter(): void {
	adapter = unavailableAdapter;
}
