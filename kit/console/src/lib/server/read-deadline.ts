export const PROTECTED_READ_TIMEOUT_MS = 5_000;
const MAX_PENDING_READS = 32;
let pendingReads = 0;

export const READ_DEADLINE_EXPIRED = Symbol('read deadline expired');
export type ReadDeadlineExpired = typeof READ_DEADLINE_EXPIRED;

export interface ReadDeadlineOptions {
	timeoutMs?: number;
	signal?: AbortSignal;
	/** Only for waiting on work whose admission and lifetime are already bounded. */
	alreadyAdmitted?: boolean;
}

/**
 * Gives every protected read a finite wait even when a mocked or defective SDK
 * promise ignores cancellation. Network callers must also pass the same budget
 * to their fetch implementation so real requests are aborted rather than left
 * detached after this waiter returns.
 */
export function readWithinDeadline<T>(
	read: () => PromiseLike<T>,
	{ timeoutMs = PROTECTED_READ_TIMEOUT_MS, signal, alreadyAdmitted = false }: ReadDeadlineOptions = {}
): Promise<T | ReadDeadlineExpired> {
	if (signal?.aborted || (!alreadyAdmitted && pendingReads >= MAX_PENDING_READS)) return Promise.resolve(READ_DEADLINE_EXPIRED);
	if (!alreadyAdmitted) pendingReads += 1;
	return new Promise((resolve) => {
		let done = false;
		const finish = (value: T | ReadDeadlineExpired) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
			resolve(value);
		};
		const onAbort = () => finish(READ_DEADLINE_EXPIRED);
		const timer = setTimeout(onAbort, timeoutMs);
		signal?.addEventListener('abort', onAbort, { once: true });
		Promise.resolve()
			.then<T | ReadDeadlineExpired>(() => signal?.aborted ? READ_DEADLINE_EXPIRED : read())
			.then((value) => {
				if (!alreadyAdmitted) pendingReads -= 1;
				finish(value);
			}, () => {
				if (!alreadyAdmitted) pendingReads -= 1;
				finish(READ_DEADLINE_EXPIRED);
			});
	});
}
