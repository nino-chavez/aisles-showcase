export function createDemoHold() {
	let stopSignal = null;
	let finishHold = null;
	let finishStop = null;
	const stopped = new Promise(resolve => { finishStop = resolve; });
	return {
		get stopSignal() { return stopSignal; },
		get stopped() { return stopped; },
		requestStop(signal) { if (stopSignal) return; stopSignal = signal; finishHold?.(); finishStop(signal); },
		wait(ms) {
			if (stopSignal) return Promise.resolve();
			return new Promise(resolve => {
				const timer = setTimeout(done, ms);
				function done() { clearTimeout(timer); finishHold = null; resolve(); }
				finishHold = done;
			});
		}
	};
}

export function demoStopError(signal) {
	const error = new Error(`demo stop requested (${signal})`);
	error.name = 'DemoStop';
	return error;
}

export function isDemoStop(error) { return error?.name === 'DemoStop'; }

export function createDemoStopController(hold, onStop = async () => {}) {
	let stopCleanup = null;
	const acquisitions = new Set();
	const acquisitionErrors = [];
	const stopped = hold.stopped.then(signal => {
		stopCleanup ??= Promise.resolve().then(() => onStop(signal));
		return signal;
	});
	return {
		checkpoint() {
			if (hold.stopSignal) throw demoStopError(hold.stopSignal);
		},
		async race(operation) {
			this.checkpoint();
			const result = await Promise.race([
				Promise.resolve().then(() => typeof operation === 'function' ? operation() : operation),
				stopped.then(signal => { throw demoStopError(signal); }),
			]);
			this.checkpoint();
			return result;
		},
		async acquire(operation, dispose, receive = () => {}) {
			this.checkpoint();
			const owned = Promise.resolve().then(operation).then(async resource => {
				if (hold.stopSignal) { await dispose(resource); throw demoStopError(hold.stopSignal); }
				// Publish ownership before resolving, so stop can close a resource even
				// if it arrives before the caller resumes from its await.
				receive(resource);
				return resource;
			});
			const settled = owned.then(
				() => { acquisitions.delete(settled); },
				error => { acquisitions.delete(settled); if (hold.stopSignal && !isDemoStop(error)) acquisitionErrors.push(error); },
			);
			acquisitions.add(settled);
			return this.race(owned);
		},
		async finishStopCleanup(timeoutMs = 10_000) {
			if (!hold.stopSignal) return;
			await stopped;
			let timer;
			try {
				await Promise.race([
					Promise.all([stopCleanup, ...acquisitions]),
					new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('demo stop cleanup exceeded its bound')), timeoutMs); }),
				]);
				if (acquisitionErrors.length) throw new Error(`late disposal failed: ${acquisitionErrors.map(error => error.message).join('; ')}`);
			} finally { clearTimeout(timer); }
		},
	};
}

export async function runDemoLifecycle({ hold, start, cleanup, writeReceipt, cleanupTimeoutMs = 12_000 }) {
	const controller = new AbortController();
	const stop = createDemoStopController(hold, () => controller.abort());
	let result = { outcome: 'passed' };
	try {
		await stop.race(() => start({ checkpoint: () => stop.checkpoint(), signal: controller.signal }));
	} catch (error) {
		if (!isDemoStop(error)) throw error;
		result = { outcome: 'stopped', stopSignal: hold.stopSignal };
	} finally {
		let timer;
		try {
			await Promise.race([
				Promise.resolve().then(cleanup),
				new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`demo cleanup exceeded ${cleanupTimeoutMs}ms`)), cleanupTimeoutMs); }),
			]);
		} finally { clearTimeout(timer); }
		await writeReceipt(result);
	}
	return result;
}
