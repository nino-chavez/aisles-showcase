import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoHold, createDemoStopController } from './demo-hold.mjs';

test('stop releases an already active hold promptly', async () => {
	const hold = createDemoHold();
	const waiting = hold.wait(200);
	hold.requestStop('SIGTERM');
	const result = await Promise.race([waiting.then(() => 'stopped'), new Promise(resolve => setTimeout(() => resolve('still-held'), 30))]);
	assert.equal(result, 'stopped');
	assert.equal(hold.stopSignal, 'SIGTERM');
});

test('a prior stop prevents a later hold and preserves the first signal', async () => {
	const hold = createDemoHold();
	hold.requestStop('SIGINT');
	hold.requestStop('SIGTERM');
	await hold.wait(200);
	assert.equal(hold.stopSignal, 'SIGINT');
});


test('an acquisition that settles after stop disposes its late resource', async () => {
	const hold = createDemoHold();
	const stop = createDemoStopController(hold);
	let finish, disposed = false;
	const pending = stop.acquire(() => new Promise(resolve => { finish = resolve; }), async () => { disposed = true; });
	await new Promise(resolve => setImmediate(resolve));
	hold.requestStop('SIGUSR2');
	await assert.rejects(pending, { name: 'DemoStop' });
	finish({});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(disposed, true);
});


test('final stop cleanup waits for late disposal and reports disposer rejection', async () => {
	const hold = createDemoHold(), stop = createDemoStopController(hold);
	let acquire;
	const pending = stop.acquire(() => new Promise(resolve => { acquire = resolve; }), async () => { throw new Error('late disposal failed'); });
	await new Promise(resolve => setImmediate(resolve));
	hold.requestStop('SIGUSR2');
	await assert.rejects(pending, { name: 'DemoStop' });
	acquire({});
	await assert.rejects(stop.finishStopCleanup(100), /late disposal failed/);
});

test('final stop cleanup refuses a pending late disposer at its bound', async () => {
	const hold = createDemoHold(), stop = createDemoStopController(hold);
	let acquire, finishDisposal;
	const pending = stop.acquire(() => new Promise(resolve => { acquire = resolve; }), () => new Promise(resolve => { finishDisposal = resolve; }));
	await new Promise(resolve => setImmediate(resolve));
	hold.requestStop('SIGUSR2');
	await assert.rejects(pending, { name: 'DemoStop' });
	acquire({});
	await assert.rejects(stop.finishStopCleanup(30), /cleanup exceeded/);
	finishDisposal();
});
