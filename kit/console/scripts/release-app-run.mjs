import { verifyMerchantSectionApprovalFeedback } from './release-app/merchant-section-approval-feedback.mjs';
import { verifyRefusalAuditAuthorityRaces, verifyConsoleRefusalAuditAuthorityRaces } from './release-app/refusal-audit-authority-races.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { chromium } from 'playwright';
import { assertDenied } from './release-app/authority-assertions.mjs';
import { runEndJourney, runReportJourney } from './release-app/report-journeys.mjs';
import { runSectionJourney, seedSectionShopperHistory } from './release-app/section-journeys.mjs';
import { preparePositiveDomainFixture } from './release-app/domain-fixtures.mjs';
import { recordPublicationRollbackBoundary, runPositiveDomainJourneys } from './release-app/domain-journeys.mjs';
import { prepareKibblePublicationFixture } from './release-app/publication-fixtures.mjs';
import { r2ObjectBridge, startRenderBridge } from './release-app/render-bridge.mjs';
import { runPublicationJourneys } from './release-app/publication-journeys.mjs';
import { runSectionPublication } from './release-app/section-publication.mjs';
import { runSectionServed, servedSecrets, servedEdgeVars } from './release-app/served-section.mjs';
import { evidenceLoopJourney } from './release-app/evidence-loop-journey.mjs';
import { runTerminalConsequences } from './release-app/terminal-consequences.mjs';
import { captureDialog } from './release-app/dialog-capture.mjs';
import { createDemoHold, createDemoStopController, demoStopError, isDemoStop } from './demo-hold.mjs';
import { bindPreparedSources, frozenBuildFingerprints } from './demo-integrity.mjs';

const ROOT = process.cwd();
const STATUS_PATH = process.env.AISLES_ACCEPTANCE_STATUS ?? './.acceptance/local-status.json';
const LEASE_MARKER = resolve('.artifacts/db-lease-ready');
const HOST = 'aisles-release-harness.localhost';
const PORT = 18797;
const runId = randomUUID();
const acceptanceScope = process.env.AISLES_ACCEPTANCE_SCOPE ?? 'full';
const demoHoldMs = Number(process.env.AISLES_DEMO_HOLD_MS ?? '0');
if (!Number.isSafeInteger(demoHoldMs) || demoHoldMs < 0 || demoHoldMs > 3_600_000) throw new Error('AISLES_DEMO_HOLD_MS must be an integer from 0 through 3600000');
const terminalCase = process.env.AISLES_TERMINAL_CASE ?? null;
const priorTerminalState = process.env.AISLES_PRIOR_TERMINAL_STATE ?? 'aborted';
const terminalFault = process.env.AISLES_TERMINAL_FAULT ?? null;
const terminalQualifiedClose = process.env.AISLES_TERMINAL_QUALIFIED_CLOSE === '1';
const terminalRestart = process.env.AISLES_TERMINAL_RESTART === '1';
const terminalConcurrency = process.env.AISLES_TERMINAL_CONCURRENCY === '1';
const terminalConcurrencyNegative = process.env.AISLES_TERMINAL_CONCURRENCY_NEGATIVE ?? null;
const terminalFreshAdmission = process.env.AISLES_TERMINAL_FRESH_ADMISSION === '1';
const terminalFreshAdmissionNegative = process.env.AISLES_TERMINAL_FRESH_ADMISSION_NEGATIVE ?? null;
const terminalFreshAdmissionOrder = process.env.AISLES_TERMINAL_FRESH_ADMISSION_ORDER ?? 'end-first';
const terminalRoleDenial = process.env.AISLES_TERMINAL_ROLE_DENIAL === '1';
const terminalRequestBoundaries = process.env.AISLES_TERMINAL_REQUEST_BOUNDARIES === '1';
const terminalMultipleActive = process.env.AISLES_TERMINAL_MULTIPLE_ACTIVE === '1';
const terminalLaterLaunch = process.env.AISLES_TERMINAL_LATER_LAUNCH === '1';
const merchantApprovalFeedback = process.env.AISLES_MERCHANT_APPROVAL_FEEDBACK === '1';
const terminalConcurrencyTimeoutMs = process.env.AISLES_TERMINAL_CONCURRENCY_TIMEOUT_MS === undefined
	? 12_000
	: Number(process.env.AISLES_TERMINAL_CONCURRENCY_TIMEOUT_MS);
const terminalFaultModes = {
	close: 'close-status-ack-readback',
	end: 'end-status-ack-readback',
};
const demoHold = createDemoHold();
const demoAbort = new AbortController();
demoHold.stopped.then(() => demoAbort.abort());
// The local-demo owner waits for this runner to close before stopping its owned
// Supabase project. Keep the runner alive long enough for this file's finally
// block to close browser, Worker and fixture resources even if stop arrives
// before the optional demo hold installs its own timer.
process.once('SIGTERM', () => demoHold.requestStop('SIGTERM'));
process.once('SIGINT', () => demoHold.requestStop('SIGINT'));
// The owned local stop uses a separate signal: dependencies also handle
// SIGTERM and may exit before this runner finishes its finally block.
process.on('SIGUSR2', () => demoHold.requestStop('SIGUSR2'));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function terminalFaultTarget(mode, clientId, runId) {
	if (!uuid.test(clientId) || !(runId === 'program-served' || uuid.test(runId))) throw new Error('terminal fault requires UUID clientId and admitted synthetic runId');
	return { mode: terminalFaultModes[mode], clientId, runId, key: `clients/${clientId}/runs/${runId}.status.json` };
}
if (terminalCase !== null && !['restore', 'close', 'end'].includes(terminalCase)) throw new Error('AISLES_TERMINAL_CASE must be restore, close, or end');
if (process.env.AISLES_TERMINAL_ROLE_DENIAL !== undefined && !terminalRoleDenial) throw new Error('AISLES_TERMINAL_ROLE_DENIAL must be 1 when provided');
if (process.env.AISLES_TERMINAL_REQUEST_BOUNDARIES !== undefined && !terminalRequestBoundaries) throw new Error('AISLES_TERMINAL_REQUEST_BOUNDARIES must be 1 when provided');
if (terminalRoleDenial && acceptanceScope !== 'section') throw new Error('AISLES_TERMINAL_ROLE_DENIAL requires AISLES_ACCEPTANCE_SCOPE=section');
if (terminalCase !== null && acceptanceScope !== 'section') throw new Error('AISLES_TERMINAL_CASE requires AISLES_ACCEPTANCE_SCOPE=section');
if (!['aborted', 'read'].includes(priorTerminalState)) throw new Error('AISLES_PRIOR_TERMINAL_STATE must be aborted or read');
if (process.env.AISLES_PRIOR_TERMINAL_STATE !== undefined && terminalCase === null) throw new Error('AISLES_PRIOR_TERMINAL_STATE requires AISLES_TERMINAL_CASE');
if (terminalCase !== null && process.env.AISLES_ACTIVE_PUBLICATION_CASES === '1') throw new Error('terminal consequence and parent-owned active-publication cases must run independently');
if (terminalFault !== null && !Object.values(terminalFaultModes).includes(terminalFault)) throw new Error(`AISLES_TERMINAL_FAULT must be ${Object.values(terminalFaultModes).join(' or ')}`);
if (process.env.AISLES_MERCHANT_APPROVAL_FEEDBACK !== undefined && (!merchantApprovalFeedback || !terminalLaterLaunch)) throw new Error('AISLES_MERCHANT_APPROVAL_FEEDBACK requires 1 and the merchant later-Launch mode');
if (process.env.AISLES_TERMINAL_LATER_LAUNCH !== undefined && !terminalLaterLaunch) throw new Error('AISLES_TERMINAL_LATER_LAUNCH must be 1 when provided');
if (terminalLaterLaunch && (acceptanceScope !== 'section' || !terminalMultipleActive || !['end', 'close'].includes(terminalCase) || priorTerminalState !== 'read' || terminalFault !== null || terminalRestart || terminalConcurrency || terminalFreshAdmission || terminalQualifiedClose || process.env.AISLES_TERMINAL_ROLE_DENIAL !== undefined)) {
	throw new Error('AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes');
}
if (terminalFault !== null && (terminalCase !== Object.entries(terminalFaultModes).find(([, mode]) => mode === terminalFault)?.[0] || acceptanceScope !== 'section' || priorTerminalState !== 'read')) {
	throw new Error('terminal fault requires AISLES_ACCEPTANCE_SCOPE=section, matching AISLES_TERMINAL_CASE, and AISLES_PRIOR_TERMINAL_STATE=read');
}
if (process.env.AISLES_TERMINAL_QUALIFIED_CLOSE !== undefined && !terminalQualifiedClose) throw new Error('AISLES_TERMINAL_QUALIFIED_CLOSE must be 1 when provided');
if (terminalQualifiedClose && !(
	(terminalCase === 'end' && terminalFault === terminalFaultModes.end && acceptanceScope === 'section' && priorTerminalState === 'read')
	|| (terminalFreshAdmission && terminalCase === 'end' && acceptanceScope === 'section' && priorTerminalState === 'read')
	|| (terminalRoleDenial && terminalCase === 'end' && acceptanceScope === 'section' && priorTerminalState === 'read')
	|| (terminalRequestBoundaries && terminalCase === 'end' && acceptanceScope === 'section' && priorTerminalState === 'read')
)) {
	throw new Error('AISLES_TERMINAL_QUALIFIED_CLOSE requires a section-scope End fault, fresh-admission, role-denial, or request-boundary mode with AISLES_PRIOR_TERMINAL_STATE=read');
}
if (process.env.AISLES_TERMINAL_RESTART !== undefined && !terminalRestart) throw new Error('AISLES_TERMINAL_RESTART must be 1 when provided');
if (terminalRestart && (!['close', 'end'].includes(terminalCase) || terminalFault !== terminalFaultModes[terminalCase] || acceptanceScope !== 'section' || priorTerminalState !== 'read')) {
	throw new Error('AISLES_TERMINAL_RESTART requires an admitted End or Close terminal fault with AISLES_ACCEPTANCE_SCOPE=section and AISLES_PRIOR_TERMINAL_STATE=read');
}
if (process.env.AISLES_TERMINAL_CONCURRENCY !== undefined && !terminalConcurrency) throw new Error('AISLES_TERMINAL_CONCURRENCY must be 1 when provided');
if (terminalConcurrency && (!['close', 'end'].includes(terminalCase) || terminalFault !== terminalFaultModes[terminalCase] || !terminalRestart || acceptanceScope !== 'section' || priorTerminalState !== 'read')) {
	throw new Error('AISLES_TERMINAL_CONCURRENCY requires section-scope End or Close recovery with the matching terminal fault, Worker restart, and a prior completed read section');
}
if (terminalConcurrencyNegative !== null && terminalConcurrencyNegative !== 'missing') throw new Error('AISLES_TERMINAL_CONCURRENCY_NEGATIVE must be missing');
if (terminalConcurrencyNegative !== null && !terminalConcurrency) throw new Error('AISLES_TERMINAL_CONCURRENCY_NEGATIVE requires AISLES_TERMINAL_CONCURRENCY=1');
if (process.env.AISLES_TERMINAL_FRESH_ADMISSION !== undefined && !terminalFreshAdmission) throw new Error('AISLES_TERMINAL_FRESH_ADMISSION must be 1 when provided');
if (terminalFreshAdmission && (terminalCase !== 'end' || terminalFault !== null || terminalConcurrency || terminalRestart || !terminalQualifiedClose || acceptanceScope !== 'section' || priorTerminalState !== 'read')) {
	throw new Error('AISLES_TERMINAL_FRESH_ADMISSION requires a section-scope qualified End with a prior completed read section and without fault, restart, or pending-concurrency modes');
}
if (terminalFreshAdmissionNegative !== null && terminalFreshAdmissionNegative !== 'missing') throw new Error('AISLES_TERMINAL_FRESH_ADMISSION_NEGATIVE must be missing');
if (terminalFreshAdmissionNegative !== null && !terminalFreshAdmission) throw new Error('AISLES_TERMINAL_FRESH_ADMISSION_NEGATIVE requires AISLES_TERMINAL_FRESH_ADMISSION=1');
if (terminalFreshAdmission && terminalFreshAdmissionNegative !== 'missing') throw new Error('AISLES_TERMINAL_FRESH_ADMISSION requires AISLES_TERMINAL_FRESH_ADMISSION_NEGATIVE=missing to prove the gate before the real pair');
if (!['end-first', 'close-first'].includes(terminalFreshAdmissionOrder)) throw new Error('AISLES_TERMINAL_FRESH_ADMISSION_ORDER must be end-first or close-first');
if (process.env.AISLES_TERMINAL_FRESH_ADMISSION_ORDER !== undefined && !terminalFreshAdmission) throw new Error('AISLES_TERMINAL_FRESH_ADMISSION_ORDER requires AISLES_TERMINAL_FRESH_ADMISSION=1');
if (terminalRoleDenial && !(terminalCase === 'close' || terminalCase === 'end' && terminalQualifiedClose)) throw new Error('AISLES_TERMINAL_ROLE_DENIAL requires Close or qualified late End');
if (terminalRoleDenial && priorTerminalState !== 'read') throw new Error('AISLES_TERMINAL_ROLE_DENIAL requires AISLES_PRIOR_TERMINAL_STATE=read');
if (terminalRoleDenial && (terminalFault !== null || terminalRestart || terminalConcurrency || terminalFreshAdmission || process.env.AISLES_ACTIVE_PUBLICATION_CASES === '1' || process.env.AISLES_TERMINAL_MULTIPLE_ACTIVE !== undefined)) throw new Error('AISLES_TERMINAL_ROLE_DENIAL runs independently of fault, restart, concurrency, fresh-admission, active-publication, and multiple-active modes');
if (terminalRequestBoundaries && (
	acceptanceScope !== 'section' || !['close', 'end'].includes(terminalCase) || priorTerminalState !== 'read'
	|| (terminalCase === 'end' && !terminalQualifiedClose)
	|| terminalFault !== null || terminalRestart || terminalConcurrency || terminalFreshAdmission || terminalRoleDenial || terminalMultipleActive || terminalLaterLaunch || merchantApprovalFeedback || process.env.AISLES_ACTIVE_PUBLICATION_CASES === '1'
)) {
	throw new Error('AISLES_TERMINAL_REQUEST_BOUNDARIES requires a plain section-scope Close, or qualified End, with a prior completed read and without fault, restart, concurrency, role-denial, multiple-active, later-Launch, merchant-feedback, or active-publication modes');
}
if (process.env.AISLES_TERMINAL_MULTIPLE_ACTIVE !== undefined && !terminalMultipleActive) throw new Error('AISLES_TERMINAL_MULTIPLE_ACTIVE must be 1 when provided');
if (terminalMultipleActive && (acceptanceScope !== 'section' || !['end', 'close'].includes(terminalCase) || priorTerminalState !== 'read' || terminalFault !== null || terminalRestart || terminalConcurrency || terminalFreshAdmission || terminalQualifiedClose)) {
	throw new Error('AISLES_TERMINAL_MULTIPLE_ACTIVE requires a plain section-scope End or Close with AISLES_PRIOR_TERMINAL_STATE=read and no fault, restart, concurrency, fresh-admission, or qualified-close mode');
}
if (!Number.isInteger(terminalConcurrencyTimeoutMs) || terminalConcurrencyTimeoutMs < 1_000 || terminalConcurrencyTimeoutMs > 30_000) throw new Error('AISLES_TERMINAL_CONCURRENCY_TIMEOUT_MS must be an integer from 1000 through 30000');
// 'section' reuses the publication harness (real Auth, compile, Linux render, review, protected publication) and then the section journey.
const publicationLike = acceptanceScope === 'publication' || acceptanceScope === 'section';
const OUTPUT = process.env.AISLES_ACCEPTANCE_OUTPUT ?? resolve(acceptanceScope === 'section' ? 'docs/reviews/2026-10-07-section-journey' : acceptanceScope === 'publication' ? 'docs/reviews/2026-10-06-three-app-browser' : 'docs/reviews/2026-10-06-authenticated-app', runId);
const BASELINE_CORE_ARCHIVE_SHA256 = 'b6d0949de14245c4aa49eb9b886b70aaed4a6a112c3afc606b26ab8e5bc8329c';
const STOREFRONT_ROOT = process.env.AISLES_RENDERER_JOURNEY_ROOT ?? 'kit/storefront/.worktrees/release-completion-20261006';
const RENDERER_IMAGE_ID = process.env.AISLES_RENDERER_IMAGE_ID ?? 'sha256:53c838fbade9d00cb8cd6af9371035b18e5d8403b01970bfac0bc926c072341b';
const MULTIPLE_ACTIVE_RENDERER_IMAGE_ID = 'sha256:6a0a51576d6ee7d35f53f4cb87b266e7c566e06afbe9e05af87cfd2784e47cd7';
if (terminalMultipleActive && RENDERER_IMAGE_ID !== MULTIPLE_ACTIVE_RENDERER_IMAGE_ID) throw new Error(`AISLES_TERMINAL_MULTIPLE_ACTIVE requires AISLES_RENDERER_IMAGE_ID=${MULTIPLE_ACTIVE_RENDERER_IMAGE_ID}`);
const receipt = { runId, host: `${HOST}:${PORT}`, startedAt: new Date().toISOString(), synthetic: true, hostedAuthentication: false, checks: [], cleanup: [] };

function need(value, name) { if (typeof value !== 'string' || !value) throw new Error(`missing ${name} in local acceptance runtime status`); return value; }
function sha(value) { return createHash('sha256').update(value).digest('hex'); }
function expectedFrozenBuilds() {
	if (!process.env.AISLES_FROZEN_BUILDS) return null;
	const value = JSON.parse(process.env.AISLES_FROZEN_BUILDS);
	for (const label of ['console', 'storefront']) for (const key of ['sourceSha256', 'dependenciesSha256', 'buildSha256']) if (!/^[0-9a-f]{64}$/.test(value?.[label]?.[key] ?? '')) throw new Error(`AISLES_FROZEN_BUILDS has no valid ${label}.${key}`);
	return value;
}
function appUrl(path = '/') { return `http://${HOST}:${PORT}${path}`; }
function errorSummary(error) {
	const value = String(error).replace(/\b(?:access_token|refresh_token|token|code)=([^\s&]+)/gi, '$1=[omitted]');
	if (/MachPortRendezvousServer/.test(value) && /Permission denied/.test(value)) return 'macOS denied Chromium Mach-port registration before a browser page opened';
	return value.replace(/\s+/g, ' ').slice(0, 480);
}

async function requireLease() {
	try { await access(LEASE_MARKER); }
	catch { throw new Error(`database lease marker is required before reading acceptance runtime status: ${LEASE_MARKER}`); }
}

async function body(req) { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks); }
class TerminalConcurrencyBarrier {
	constructor({ clientId, expected, timeoutMs, beforeForward = null }) {
		this.path = `/stores/${clientId}/controls`;
		this.beforeForward = beforeForward;
		this.expected = expected.map((entry) => {
			const parsed = JSON.parse(entry.bytes);
			if (parsed.requestId !== entry.requestId || parsed.action !== entry.action) throw new Error('terminal concurrency expected request does not match its saved bytes');
			return { ...entry, used: false };
		});
		this.arrivals = [];
		this.inFlight = 0;
		this.maximumInFlight = 0;
		this.finished = 0;
		this.settled = false;
		this.gate = new Promise((resolve, reject) => { this.releaseGate = resolve; this.rejectGate = reject; });
		this.completion = new Promise((resolve, reject) => { this.resolveCompletion = resolve; this.rejectCompletion = reject; });
		this.expiry = new Promise((_, reject) => { this.rejectExpiry = reject; });
		this.gate.catch(() => {});
		this.completion.catch(() => {});
		this.expiry.catch(() => {});
		this.timeout = setTimeout(() => this.reject('terminal_concurrency_timeout'), timeoutMs);
	}

	take({ method, path, bytes }) {
		if (method !== 'POST' || path !== this.path || !bytes) return null;
		const text = bytes.toString('utf8');
		const index = this.expected.findIndex((entry) => !entry.used && entry.bytes === text);
		if (index < 0) return null;
		this.expected[index].used = true;
		return (forward) => this.forward(index, forward);
	}

	async forward(index, forward) {
		const expected = this.expected[index];
		this.arrivals.push({ requestId: expected.requestId, action: expected.action, arrivalAt: new Date().toISOString() });
		if (this.arrivals.length === this.expected.length) {
			try { this.beforeForwardObservation = await this.beforeForward?.(); }
			catch (error) { this.reject(error.message); }
			this.releaseGate();
		}
		await this.gate;
		this.inFlight++;
		this.maximumInFlight = Math.max(this.maximumInFlight, this.inFlight);
		const arrival = this.arrivals.find((entry) => entry.requestId === expected.requestId && entry.action === expected.action && entry.forwardStartedAt === undefined);
		arrival.forwardStartedAt = new Date().toISOString();
		try {
			const response = await Promise.race([forward(), this.expiry]);
			arrival.status = response.status;
			return response;
		} catch (error) {
			this.rejectCompletion(error);
			throw error;
		} finally {
			this.inFlight--;
			arrival.forwardFinishedAt = new Date().toISOString();
			this.finished++;
			if (this.finished === this.expected.length && !this.settled) {
				this.settled = true;
				clearTimeout(this.timeout);
				this.resolveCompletion(this.snapshot());
			}
		}
	}

	reject(reason) {
		if (this.settled) return;
		this.settled = true;
		clearTimeout(this.timeout);
		const error = Object.assign(new Error(reason), { code: reason });
		this.rejectGate(error);
		this.rejectCompletion(error);
		this.rejectExpiry(error);
	}

	async wait() { return this.completion; }
	cleanup() { if (!this.settled) this.reject('terminal_concurrency_cleanup'); }
	snapshot() {
		const forwarded = this.arrivals.filter(entry => entry.forwardStartedAt !== undefined && entry.forwardFinishedAt !== undefined);
		const overlap = forwarded.length > 1 && forwarded.some((entry, index) => forwarded.slice(index + 1).some(other =>
			Date.parse(entry.forwardStartedAt) <= Date.parse(other.forwardFinishedAt)
			&& Date.parse(other.forwardStartedAt) <= Date.parse(entry.forwardFinishedAt)
		));
		return {
			protectedEndpoint: this.path,
			expectedRequests: this.expected.map(({ requestId, action }) => ({ requestId, action })),
			arrivals: this.arrivals,
			maximumInFlight: this.maximumInFlight,
			beforeForwardObservation: this.beforeForwardObservation ?? null,
			allArrivedBeforeForward: this.arrivals.length === this.expected.length && this.arrivals.every(entry => entry.forwardStartedAt) && Math.max(...this.arrivals.map(entry => Date.parse(entry.arrivalAt))) <= Math.min(...this.arrivals.map(entry => Date.parse(entry.forwardStartedAt))),
			overlapObserved: overlap,
		};
	}
}
let terminalConcurrencyBarrier = null;
async function startProxy(runtime) {
	const server = createServer(async (req, res) => {
		try {
			const bytes = ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : await body(req);
			const path = new URL(req.url ?? '/', appUrl()).pathname;
			const guarded = terminalConcurrencyBarrier?.take({ method: req.method, path, bytes });
			const forward = () => runtime.fetch(appUrl(req.url ?? '/'), { method: req.method, headers: req.headers, body: bytes, redirect: 'manual' });
			const response = guarded ? await guarded(forward) : await forward();
			const headers = Object.fromEntries(response.headers);
			const cookies = response.headers.getSetCookie();
			if (cookies.length) headers['set-cookie'] = cookies;
			res.writeHead(response.status, headers);
			res.end(Buffer.from(await response.arrayBuffer()));
		} catch (error) {
			if (error?.code === 'terminal_concurrency_timeout' || error?.code === 'terminal_concurrency_cleanup') {
				res.writeHead(504, { 'content-type': 'application/json', 'cache-control': 'no-store' });
				res.end(JSON.stringify({ ok: false, reason: error.code }));
				return;
			}
			res.writeHead(500); res.end(`acceptance proxy error: ${String(error)}`);
		}
	});
	await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(PORT, '127.0.0.1', resolveListen); });
	return server;
}
async function getMagicLink(mailUrl, email) {
	for (let tries = 0; tries < 40; tries++) {
		const list = await fetch(`${mailUrl}/api/v1/messages?limit=100`).then(r => r.ok ? r.json() : Promise.reject(new Error(`mail list ${r.status}`)));
		const messages = Array.isArray(list.messages) ? list.messages : Array.isArray(list) ? list : [];
		for (const message of messages) {
			if (!JSON.stringify(message).includes(email)) continue;
			const id = message.ID ?? message.id;
			if (!id) continue;
			const detail = await fetch(`${mailUrl}/api/v1/message/${id}`).then(r => r.json());
			const text = JSON.stringify(detail).replaceAll('\\/', '/').replaceAll('\\u0026', '&');
			const match = text.match(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/);
			if (match) return match[0].replaceAll('&amp;', '&');
		}
		await new Promise(resolveWait => setTimeout(resolveWait, 250));
	}
	throw new Error(`no captured OTP verification link arrived for ${email}`);
}
async function createUser(apiUrl, serviceKey, email) {
	const response = await fetch(`${apiUrl}/auth/v1/admin/users`, { method: 'POST', headers: { authorization: `Bearer ${serviceKey}`, apikey: serviceKey, 'content-type': 'application/json' }, body: JSON.stringify({ email, email_confirm: true }), signal: AbortSignal.any([demoAbort.signal, AbortSignal.timeout(5_000)]) });
	if (!response.ok) throw new Error(`synthetic user creation failed: ${response.status}`);
	const user = await response.json();
	return user.id;
}
async function login(page, email, mailUrl, apiUrl) {
	receipt.currentLoginRole = email.split('-')[1];
	const loginResponse = await page.goto(appUrl(`/login?next=${encodeURIComponent('/stores')}`), {waitUntil:'domcontentloaded'});
	if (await page.getByLabel('Email address').count() !== 1) throw new Error(`Login page ${loginResponse?.status()} ${page.url()}: ${(await page.locator('body').innerText()).slice(0, 1800)}`);
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await page.getByText('Check your email for a sign-in link.').waitFor();
	const magic = await getMagicLink(mailUrl, email);
	const verification = new URL(magic);
	assert.equal(verification.origin, new URL(apiUrl).origin, 'verification link must use owned local Auth');
	let verified;
	try { verified = await page.goto(verification.toString(), {waitUntil:'domcontentloaded'}); }
	catch { throw new Error('Local OTP verification navigation did not complete; verification URL omitted.'); }
	try { await page.getByRole('heading', { name: 'Choose a store' }).waitFor({ timeout: 5000 }); }
	catch { receipt.returnErrors = (await page.content()).match(/message[:=]\s*["'][^"']{0,220}/g); throw new Error(`OTP return ${verified?.status()} path=${new URL(page.url()).pathname}: ${(await page.locator('body').innerText()).slice(0, 1800)}`); }
}
async function storeHeading(page, name) {
  try { await page.getByRole('heading', { name }).waitFor({ timeout: 5000 }); }
  catch { await page.screenshot({ path: resolve(OUTPUT, 'failed-store.png') }); throw new Error(`Store path=${new URL(page.url()).pathname}: ${(await page.locator('body').innerText()).slice(0, 1800)}`); }
}
async function capture(page, name, width, height, scale = 1) {
	await page.setViewportSize({ width, height });
	await page.evaluate(scale => { document.documentElement.style.fontSize = `${scale * 100}%`; }, scale);
	const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
	const positions = [];
	for (let top=0; top<scrollHeight; top+=height) positions.push(Math.min(top, Math.max(0,scrollHeight-height)));
	const unique = [...new Set(positions)];
	assert.ok(unique.length <= 30, `${name} exceeds bounded capture inventory`);
	for (const [index,top] of unique.entries()) {
		await page.evaluate(top => window.scrollTo(0,top), top);
		const filename = `${name}${index ? `-part${index+1}` : ''}.png`;
		await page.screenshot({path:resolve(OUTPUT,filename),fullPage:false});
		(receipt.captures ??= []).push({file:filename,path:new URL(page.url()).pathname,width,height,textScale:scale,scrollTop:top,scrollHeight});
	}
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
	if (!overflow) receipt.overflowDimensions = await page.evaluate(() => ({scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth}));
	if (!overflow) receipt.overflow = await page.locator('body *').evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().right > document.documentElement.clientWidth || node.scrollWidth > node.clientWidth + 1).slice(0,12).map(node => ({tag:node.tagName, classes:node.className, text:node.textContent?.slice(0,100), right:node.getBoundingClientRect().right}))); 
	assert.equal(overflow, true, `${name} has horizontal overflow`);
	await page.evaluate(() => { document.documentElement.style.fontSize = ''; window.scrollTo(0,0); });
}

async function captureDestinations(page, store, role) {
	for (const destination of ['program','changes','copy','sections','versions','reports','activity','access']) {
		const response = await page.goto(appUrl(`/stores/${store}/${destination}`), {waitUntil:'domcontentloaded'});
		assert.equal(response?.status(), 200, `${role} ${destination} destination`);
		await page.locator('#store-main h1').first().waitFor({timeout:5000});
		// These stores deliberately have no source import or report. Capture the actual honest empty/unavailable state.
		await capture(page, `${role}-${destination}-desktop`, 1440, 900);
		await capture(page, `${role}-${destination}-phone`, 390, 844);
		await capture(page, `${role}-${destination}-phone-text200`, 390, 844, 2);
	}
	await page.goto(appUrl(`/stores/${store}`), {waitUntil:'domcontentloaded'});
	await storeHeading(page, /Acceptance A/);
	receipt.checks.push(`${role} actual authenticated destination renders; synthetic empty-store fixtures, not positive domain-write journeys`);
}

async function runJourney() {
let sql;
let runtime, proxy, browser, domainFixture, reporterRole, compilerRole, publisherRole, publicationFixture, renderBridge, publicationRun, ingestRole;
const created = { users: [], stores: [] };
let stoppedCleanup = null;
let stopCleanupError = null;
const stop = createDemoStopController(demoHold, async () => {
	const close = Promise.allSettled([
		browser?.close(),
		domainFixture?.cleanup(),
		renderBridge?.close(),
		publicationFixture?.cleanup(),
		proxy && new Promise(resolveClose => proxy.close(resolveClose)),
		runtime?.close(),
	].filter(Boolean));
	let timer;
	try {
		const results = await Promise.race([close, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('demo stop cleanup exceeded 10 seconds')), 10_000); })]);
		const failed = results.filter(result => result.status === 'rejected');
		if (failed.length) throw new Error('one or more demo resources failed to close');
	} catch (error) { stopCleanupError = errorSummary(error); process.exitCode = 1; }
	finally {
		clearTimeout(timer);
		// Fixture cleanup still needs the admin connection. End it only after
		// resource cleanup settles or times out, within the owner's15s stop window.
		try { await sql?.end({ timeout: 2 }); }
		catch (error) { stopCleanupError ??= errorSummary(error); process.exitCode = 1; }
		stoppedCleanup = close;
	}
});
try {
	// Do not even read the parent-owned status (which contains connection material) until
	// the SQL owner explicitly yields the isolated acceptance database to this harness.
	await stop.race(() => requireLease());
	const runtimeStatus = JSON.parse(await stop.race(() => readFile(STATUS_PATH, 'utf8')));
	const apiUrl = need(runtimeStatus.API_URL, 'API_URL').replace(/\/$/, '');
	const publicKey = need(runtimeStatus.PUBLISHABLE_KEY ?? runtimeStatus.ANON_KEY, 'PUBLISHABLE_KEY');
	const serviceKey = need(runtimeStatus.SERVICE_ROLE_KEY, 'SERVICE_ROLE_KEY');
	const dbUrl = need(runtimeStatus.DB_URL, 'DB_URL');
	const mailUrl = need(runtimeStatus.MAILPIT_URL ?? runtimeStatus.INBUCKET_URL, 'MAILPIT_URL').replace(/\/$/, '');
	if (!apiUrl.includes('127.0.0.1:55482') || !mailUrl.includes('127.0.0.1:55483') || !dbUrl.includes('127.0.0.1:55481')) throw new Error('acceptance runtime refuses a non-isolated Supabase port');
	if (!await stop.race(() => fetch(`${apiUrl}/auth/v1/health`, { signal: AbortSignal.any([demoAbort.signal, AbortSignal.timeout(5_000)]) }).then(r => r.ok).catch(() => false))) throw new Error('local Supabase Auth health check failed');
	await stop.race(() => mkdir(OUTPUT, { recursive: true }));
	// Wrangler otherwise writes beneath the user home directory. The acceptance
	// command owns this output directory, so keep its local-only diagnostics beside
	// the receipt rather than requiring an ambient writable home-folder path.
	process.env.WRANGLER_LOG_PATH = resolve(OUTPUT, 'wrangler.log');
	// Miniflare otherwise creates node_modules/.mf/cf.json during startup.
	// Keep generated runtime metadata outside the frozen dependency tree.
	process.env.MINIFLARE_CACHE_DIR = resolve(OUTPUT, '.miniflare-cache');
	// Wrangler reads this process option while its module is initialized, so import
	// it only after the owned log location exists.
	const { createTestHarness } = await stop.race(() => import('wrangler'));
	sql = postgres(dbUrl, { max: 1, prepare: false });
	const buildWorker = resolve('.svelte-kit/cloudflare/_worker.js');
		const expectedBuilds = expectedFrozenBuilds();
		const actualBuilds = expectedBuilds ? { console: await stop.race(() => frozenBuildFingerprints(ROOT)), storefront: await stop.race(() => frozenBuildFingerprints(STOREFRONT_ROOT)) } : null;
		const packageDependency = JSON.parse(await stop.race(() => readFile('package.json', 'utf8'))).dependencies['aisles-core'];
		const [workerSource, storefrontWorkerSource, packageSource, packageArchive] = await stop.race(() => Promise.all([
			readFile(buildWorker),
			readFile(resolve(STOREFRONT_ROOT, '.svelte-kit/cloudflare/_worker.js')),
			readFile('node_modules/aisles-core/package.json'),
			readFile(packageDependency.replace(/^file:/, '')),
		]));
	const servedFiles = {};
    async function hashServed(directory) {
        for (const entry of await readdir(directory,{withFileTypes:true})) {
            const location=resolve(directory,entry.name);
            if(entry.isDirectory())await hashServed(location);
            else if(entry.isFile())servedFiles[location.slice(resolve('.svelte-kit/cloudflare').length+1)]=sha(await readFile(location));
        }
    }
	await stop.race(() => hashServed(resolve('.svelte-kit/cloudflare')));
	await stop.race(() => writeFile(resolve(OUTPUT,'served-files.json'),JSON.stringify(servedFiles,null,2)));
	receipt.sources = {
		consoleWorkerSha256: sha(workerSource),
		storefrontWorkerSha256: sha(storefrontWorkerSource),
		servedFilesManifestSha256: sha(JSON.stringify(servedFiles)),
		installedCorePackageSha256: sha(packageSource),
		installedCorePackageArchiveSha256: sha(packageArchive),
		installedCorePackage: JSON.parse(packageSource).name,
	};
	bindPreparedSources({ receipt, expectedBuilds, actualBuilds, preparedIntegritySha256: process.env.AISLES_PREPARED_INTEGRITY_SHA256 });
	if (acceptanceScope === 'publication') assert.equal(receipt.sources.installedCorePackageArchiveSha256, BASELINE_CORE_ARCHIVE_SHA256, 'installed Core archive is not the accepted b6d0 baseline');
	const storeA = (acceptanceScope === 'section' && process.env.AISLES_SECTION_STORE_ID) || randomUUID(), storeB = randomUUID(); created.stores.push(storeA, storeB);
	reporterRole = `release_domain_reporter_${randomUUID().replaceAll('-', '')}`;
	const reporterPassword = randomUUID();
	await sql.unsafe(`create role ${reporterRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${reporterPassword}'`);
	await sql.unsafe(`grant aisles_reporter to ${reporterRole}`);
	const reporterConnection = new URL(dbUrl); reporterConnection.username = reporterRole; reporterConnection.password = reporterPassword;
	compilerRole = `release_domain_compiler_${randomUUID().replaceAll('-', '')}`;
	const compilerPassword = randomUUID();
	await sql.unsafe(`create role ${compilerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${compilerPassword}'`);
	await sql.unsafe(`grant aisles_compile to ${compilerRole}`);
	const compilerConnection = new URL(dbUrl); compilerConnection.username = compilerRole; compilerConnection.password = compilerPassword;
	let publisherConnection;
	if (publicationLike) {
		publisherRole = `release_pub_publisher_${randomUUID().replaceAll('-', '')}`;
		const publisherPassword = randomUUID();
		await sql.unsafe(`create role ${publisherRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${publisherPassword}'`);
		await sql.unsafe(`grant aisles_publisher to ${publisherRole}`);
		publisherConnection = new URL(dbUrl); publisherConnection.username = publisherRole; publisherConnection.password = publisherPassword;
	}
	// The accepted Console config has no Hyperdrive binding. The publication scope runs the SAME built worker and
	// assets with the review/publish service binding the deployed Console is wired for, and with one KV namespace shared with the edge
	// worker (as deployed). wrangler.acceptance.jsonc gives the Console its own KV id.
	// Served half of the section journey: labelled test credentials for the local edge/Storefront pair, and a restricted ingest role for the
	// real Core queue consumer. Both live only for this run.
	const served = acceptanceScope === 'section' ? servedSecrets() : null;
	let ingestConnection = null;
	if (served) {
		ingestRole = `release_served_ingest_${randomUUID().replaceAll('-', '')}`;
		const ingestPassword = randomUUID();
		await sql.unsafe(`create role ${ingestRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${ingestPassword}'`);
		await sql.unsafe(`grant aisles_ingest to ${ingestRole}`);
		ingestConnection = new URL(dbUrl); ingestConnection.username = ingestRole; ingestConnection.password = ingestPassword;
	}
	const consoleWorker = publicationLike
		? { config: { name: 'aisles-release-app-acceptance', main: resolve('.svelte-kit/cloudflare/_worker.js'), compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_als'], assets: { binding: 'ASSETS', directory: resolve('.svelte-kit/cloudflare') }, r2_buckets: [{ binding: 'EDGE_R2', bucket_name: 'release-app-edge' }], kv_namespaces: [{ binding: 'EDGE_KV', id: 'release-app-edge' }], services: [{ binding: 'OPERATOR', service: 'release-app-local-edge', entrypoint: 'OperatorEntrypoint' }, { binding: 'COMPILE', service: 'release-app-local-edge', entrypoint: 'CompileEntrypoint' }], hyperdrive: [{ binding: 'PUBLICATION_HYPERDRIVE', id: 'release-app-publication', localConnectionString: publisherConnection.toString() }], vars: { PUBLIC_SUPABASE_URL: apiUrl, PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey, REFUSAL_AUDIT_SERVER_SECRET: serviceKey } } }
		: { configPath: './wrangler.acceptance.jsonc', vars: { PUBLIC_SUPABASE_URL: apiUrl, PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey, REFUSAL_AUDIT_SERVER_SECRET: serviceKey } };
	runtime = createTestHarness({ root: ROOT, workers: [
		consoleWorker,
		{ config: { name: 'release-app-local-edge', main: resolve('scripts/release-app/local-edge-worker.ts'), compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_compat'], workflows: [{ name: 'release-app-compile', binding: 'COMPILE_WORKFLOW', class_name: 'AcceptanceCompileWorkflow' }], vars: { CF_VERSION_METADATA: { id: 'synthetic-local-release-b6d0' }, AISLES_ACCEPTANCE_FIXTURE: 'domain', ...(publicationLike ? { AISLES_ACCEPTANCE_PROVIDER: 'kibble' } : {}), WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ [storeA]: { storefrontChannel: 'synthetic-feed', currency: 'USD', assignmentSalt: 'A'.repeat(43) } }), ...(served ? servedEdgeVars(served, storeA) : {}) }, r2_buckets: [{ binding: 'EDGE_R2', bucket_name: 'release-app-edge' }], kv_namespaces: [{ binding: 'EDGE_KV', id: 'release-app-edge' }], durable_objects: { bindings: [{ name: 'POINTER', class_name: 'PointerObject' }, ...(served ? [{ name: 'REPLAY_GUARD', class_name: 'ReplayGuardObject' }, { name: 'SESSION_STATE', class_name: 'SessionStateObject' }, { name: 'SPEND_COUNTER', class_name: 'SpendCounterObject' }] : [])] }, migrations: [{ tag: 'v1', new_sqlite_classes: ['PointerObject', 'ReplayGuardObject', 'SessionStateObject', 'SpendCounterObject'] }], services: [{ binding: 'OPERATOR', service: 'release-app-local-edge', entrypoint: 'OperatorEntrypoint' }], hyperdrive: [{ binding: 'PROGRAM_READ_HYPERDRIVE', id: 'release-app-domain-reader', localConnectionString: reporterConnection.toString() }, { binding: 'ZONE_TEST_READ_HYPERDRIVE', id: 'release-app-zone-test-read', localConnectionString: reporterConnection.toString() }, { binding: 'COMPILER_TEST_HYPERDRIVE', id: 'release-app-domain-compiler', localConnectionString: compilerConnection.toString() }, ...(ingestConnection ? [{ binding: 'HYPERDRIVE', id: 'release-app-ingest', localConnectionString: ingestConnection.toString() }] : []), ...(publisherConnection ? [{ binding: 'PUBLICATION_HYPERDRIVE', id: 'release-app-publication', localConnectionString: publisherConnection.toString() }] : [])] } },
		...(served ? [{ config: { name: 'release-app-storefront', main: resolve('scripts/release-app/storefront-wrapper.ts'), compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_compat'], assets: { binding: 'ASSETS', directory: resolve('.artifacts/storefront-copy/.svelte-kit/cloudflare') }, services: [{ binding: 'EDGE', service: 'release-app-local-edge' }], vars: { AISLES_BRAND_CLIENT_ID: storeA, AISLES_EDGE_URL: 'http://aisles-edge.local', AISLES_KEY_ID: served.edgeKeyId, AISLES_SIGNING_SECRET: served.signingSecret, AISLES_ASSIGNMENT_SALT: served.assignmentSalt, AISLES_SYNTHETIC_KEY_ID: served.syntheticKeyId, AISLES_SYNTHETIC_SECRET: served.syntheticSecret, AISLES_SIMULATED_KEY_ID: served.simulatedKeyId, AISLES_SIMULATED_SECRET: served.simulatedSecret, SHOPIFY_STORE_DOMAIN: 'kibble-and-co.myshopify.com', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'controlled-stand-in' } } }] : [])
	] });
	await stop.race(() => runtime.listen());
	proxy = await stop.acquire(() => startProxy(runtime), server => new Promise(resolveClose => server.close(resolveClose)), resource => { proxy = resource; });
	const terminalConcurrencyTransport = terminalConcurrency ? {
		negative: terminalConcurrencyNegative,
		readPending: async ({ clientId, runId, requestId }) => {
			terminalFaultTarget(terminalCase, clientId, runId);
			assert.ok(/^[\w-]{1,128}$/.test(requestId), 'terminal concurrency inspects only an admitted saved request ID');
			const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operation?${new URLSearchParams({ clientId, runId, requestId })}`);
			assert.equal(response.status, 200, 'concurrency reads the real Core terminal operation');
			return response.json();
		},
		arm: ({ clientId, expected, beforeForward = null }) => {
			assert.equal(terminalConcurrencyBarrier, null, 'only one terminal concurrency barrier may be armed');
			const barrier = new TerminalConcurrencyBarrier({ clientId, expected, timeoutMs: terminalConcurrencyTimeoutMs, beforeForward });
			terminalConcurrencyBarrier = barrier;
			return {
				wait: () => barrier.wait(),
				snapshot: () => barrier.snapshot(),
				cleanup: () => {
					barrier.cleanup();
					if (terminalConcurrencyBarrier === barrier) terminalConcurrencyBarrier = null;
				},
			};
		},
		limits: { timeoutMs: terminalConcurrencyTimeoutMs, description: 'overlapping protected endpoint requests at the Node proxy; not a Durable Object scheduling-order claim' },
	} : null;
	const terminalFreshAdmissionTransport = terminalFreshAdmission ? {
			readJournal: async ({ clientId, runId }) => {
				terminalFaultTarget('end', clientId, runId);
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operations?${new URLSearchParams({ clientId, runId })}`);
				assert.equal(response.status, 200, 'fresh-admission reads the real Core SQLite terminal journal');
				return response.json();
			},
			readOperation: async ({ clientId, runId, requestId }) => {
				terminalFaultTarget('end', clientId, runId);
				assert.ok(/^[\w-]{1,128}$/.test(requestId), 'fresh-admission inspects only a captured original request ID');
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operation?${new URLSearchParams({ clientId, runId, requestId })}`);
				assert.equal(response.status, 200, 'fresh-admission reads the real Core SQLite terminal operation');
				return response.json();
			},
			readImmutableLaunch: async ({ clientId, runId }) => {
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/object?${new URLSearchParams({ key: `clients/${clientId}/runs/${runId}.json` })}`);
				assert.equal(response.status, 200, 'fresh-admission reads the immutable launch record');
				return response.json();
			},
			readTerminalStatus: async ({ clientId, runId }) => {
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/object?${new URLSearchParams({ key: `clients/${clientId}/runs/${runId}.status.json` })}`);
				assert.equal(response.status, 200, 'fresh-admission reads the saved terminal status object');
				return response.json();
			},
			arm: ({ clientId, expected, beforeForward = null }) => {
				assert.equal(terminalConcurrencyBarrier, null, 'only one terminal barrier may be armed');
				const barrier = new TerminalConcurrencyBarrier({ clientId, expected, timeoutMs: terminalConcurrencyTimeoutMs, beforeForward });
				terminalConcurrencyBarrier = barrier;
				return {
					wait: () => barrier.wait(),
					snapshot: () => barrier.snapshot(),
					cleanup: () => {
						barrier.cleanup();
						if (terminalConcurrencyBarrier === barrier) terminalConcurrencyBarrier = null;
					},
				};
			},
			limits: { timeoutMs: terminalConcurrencyTimeoutMs, description: 'overlapping protected endpoint requests at the Node proxy; this proves neither Durable Object scheduling order nor a hosted-runtime result' },
		} : null;
	const terminalRoleDenialTransport = terminalRoleDenial ? {
		verifyAuditRaces: () => verifyRefusalAuditAuthorityRaces({ connection: dbUrl, store: storeA, users: receipt.provisioned.fixtureIds.users }),
		readConsoleRefusal: async ({ clientId, requestId }) => {
			assert.ok(uuid.test(clientId) && /^[\w-]{1,128}$/.test(requestId), 'Console refusal read requires the exact synthetic store/request');
			const rows = await sql`select refusal_id,client_id,actor_user_id,actor_session_id,source,action,reason,request_id,refused_at from public.final_close_role_refusals where client_id=${clientId} and request_id=${requestId}`;
			return JSON.parse(JSON.stringify(rows));
		},
		expectedActor: role => receipt.provisioned.fixtureIds.users[role],
		readJournal: async ({ clientId, runId }) => {
			if (!uuid.test(clientId) || !(runId === 'program-served' || uuid.test(runId))) throw new Error('role-denial journal requires an admitted synthetic terminal target');
			const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operations?${new URLSearchParams({ clientId, runId })}`);
			assert.equal(response.status, 200, 'role-denial reads the real Core SQLite terminal journal');
			return response.json();
		},
		readOperation: async ({ clientId, runId, requestId }) => {
			if (!uuid.test(clientId) || !(runId === 'program-served' || uuid.test(runId)) || !/^[\w-]{1,128}$/.test(requestId)) throw new Error('role-denial operation requires an admitted synthetic terminal target and request ID');
			const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operation?${new URLSearchParams({ clientId, runId, requestId })}`);
			assert.equal(response.status, 200, 'role-denial reads the real Core SQLite terminal operation');
			return response.json();
		},
		readTerminalAuthority: async ({ clientId, runId }) => {
			if (!uuid.test(clientId) || !(runId === 'program-served' || uuid.test(runId))) throw new Error('role-denial authority read requires an admitted synthetic terminal target');
			const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/object?${new URLSearchParams({ key: `clients/${clientId}/runs/${runId}.status.json` })}`);
			assert.equal(response.status, 200, 'role-denial reads the raw terminal authority/status object');
			return response.json();
		},
		limits: { transport: 'existing read-only local-edge terminal journal and R2 object diagnostics; no fixture endpoint writes or status seeding' },
	} : null;
	const terminalRestartTransport = terminalRestart ? {
		reload: async ({ testClockOffsetMs, clientId, runId, requestId }) => {
			// Read executable names only, never process arguments or environment.
			const ownedWorkerdPids = () => {
				const rows = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 5000 }).split('\n')
					.map(line => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)).filter(Boolean)
					.map(match => ({ pid: Number(match[1]), parent: Number(match[2]), executable: match[3] }));
				const owned = new Set([process.pid]);
				for (let previous = -1; previous !== owned.size;) {
					previous = owned.size;
					for (const row of rows) if (owned.has(row.parent)) owned.add(row.pid);
				}
				return rows.filter(row => owned.has(row.pid) && /(?:^|\/)workerd$/.test(row.executable)).map(row => row.pid).sort((a, b) => a - b);
			};
			const instance = async () => {
				const response = await runtime.getWorker('release-app-local-edge').fetch('https://fixture.local/__acceptance/runtime-instance');
				assert.equal(response.status, 200, 'fixture runtime-instance diagnostic');
				return response.json();
			};
			const before = await instance();
			const operation = async () => {
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operation?${new URLSearchParams({ clientId, runId, requestId })}`);
				assert.equal(response.status, 200, 'fixture reads the real Core SQLite terminal operation');
				return response.json();
			};
			const journalBefore = await operation();
			assert.equal(journalBefore.present, true, 'the real terminal operation is saved before reload');
			assert.equal(journalBefore.pending, true, 'the saved terminal operation remains incomplete before reload');
			const processesBefore = ownedWorkerdPids();
			const reloadToken = randomUUID();
			let changed = false;
			// Wrangler documents update() as a reload of the running Workers. Unlike
			// reset(), it does not recreate harness storage, so the existing R2, KV
			// and Durable Object SQLite bindings remain attached to this harness.
			await runtime.update(current => ({
				...current,
				workers: current.workers.map(worker => {
					if (!('config' in worker) || worker.config.name !== 'release-app-local-edge') return worker;
					changed = true;
					return { ...worker, config: { ...worker.config, vars: { ...worker.config.vars, AISLES_ACCEPTANCE_RELOAD_TOKEN: reloadToken } } };
				}),
			}));
			assert.equal(changed, true, 'same-configuration reload changed only the local edge test variable');
			const restoreClock = async (worker, url) => {
				const response = await worker.fetch(url, { method: 'POST', body: JSON.stringify({ offsetMs: testClockOffsetMs }) });
				assert.equal(response.status, 200, 'test clock restore after Worker reload');
				return response.json();
			};
			const [edgeClock, storefrontClock] = await Promise.all([
				restoreClock(runtime.getWorker('release-app-local-edge'), 'https://fixture.local/__acceptance/clock'),
				restoreClock(runtime.getWorker('release-app-storefront'), 'https://kibble.signalx.studio/__acceptance/clock'),
			]);
			const after = await instance();
			const journalAfter = await operation();
			assert.deepEqual(journalAfter, journalBefore, 'reload retains the original pending Core SQLite terminal intent');
			const processesAfter = ownedWorkerdPids();
			const removed = processesBefore.filter(pid => !processesAfter.includes(pid));
			const added = processesAfter.filter(pid => !processesBefore.includes(pid));
			const retained = processesBefore.filter(pid => processesAfter.includes(pid));
			const replaced = processesBefore.length > 0 && processesAfter.length > 0 && processesBefore.every(pid => !processesAfter.includes(pid));
			assert.notEqual(after.instanceId, before.instanceId, 'Wrangler update reloads the local edge Worker isolate');
			assert.equal(after.reloadToken, reloadToken, 'the changed test-only reload variable reached the reloaded isolate');
			assert.equal(after.clockOffsetMs, testClockOffsetMs, 'the local edge test clock was restored after reload');
			assert.equal(edgeClock.offsetMs, testClockOffsetMs, 'local edge clock restore response');
			assert.equal(storefrontClock.offsetMs, testClockOffsetMs, 'Storefront clock restore response');
			return { semantics: 'Wrangler TestHarness.update worker-isolate reload; workerd process evidence recorded separately; Node harness and local database stay running', before, after, pendingSqliteIntent: { before: journalBefore, after: journalAfter, preserved: true }, processes: { before: processesBefore, after: processesAfter, removed, added, retained, workerdProcessReplacementObserved: removed.length > 0 && added.length > 0, allOwnedWorkerdProcessesReplaced: replaced }, testClock: { offsetMs: testClockOffsetMs, edgeRestored: true, storefrontRestored: true } };
		},
	} : null;
	const labels = { operator: `acceptance-o-${runId}@example.test`, merchant: `acceptance-m-${runId}@example.test`, principal: `acceptance-p-${runId}@example.test`, support: `acceptance-support-${runId}@example.test` };
	const users = {};
	for (const [role, email] of Object.entries(labels)) { users[role] = await stop.race(() => createUser(apiUrl, serviceKey, email)); created.users.push(users[role]); }
	await sql`insert into public.clients (id,name,kind) values (${storeA},${`Acceptance A · Mock — synthetic data`},'reference'), (${storeB},${`Acceptance B · Mock — synthetic data`},'reference')`;
	await sql`insert into public.memberships (client_id,user_id,role) values (${storeA},${users.operator},'operator'),(${storeB},${users.operator},'operator'),(${storeA},${users.principal},'principal')`;
	for (const user of Object.values(users)) {
		await sql`insert into private.merchant_people(person_id,affiliation_status,source_reference) values(${user},'independent','Synthetic authenticated app acceptance')`;
		await sql`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values(${user},${user},'Synthetic authenticated app acceptance')`;
	}
	await sql`insert into private.support_verifier_capabilities(user_id,source_reference) values(${users.support},'Synthetic acceptance support assignment')`;
	receipt.provisioned = { roles: Object.keys(labels), stores: 2, identifiersDigest: sha(JSON.stringify({ users, storeA, storeB })), fixtureIds: { users, storeA, storeB } };
	try {
		browser = await stop.acquire(() => chromium.launch({
			headless: true,
			timeout: 5_000,
			...(process.env.AISLES_ACCEPTANCE_PLAYWRIGHT_EXECUTABLE
				? { executablePath: process.env.AISLES_ACCEPTANCE_PLAYWRIGHT_EXECUTABLE }
				: {}),
		}), resource => resource.close(), resource => { browser = resource; });
		} catch (error) {
			if (isDemoStop(error)) throw error;
			// Do not mislabel a denied local GUI/browser capability as an application
		// failure. The receipt preserves the exact launch boundary and keeps this
		// script runnable in a host that permits Playwright.
		receipt.browserRuntime = {
			observed: false,
			blockedAt: 'chromium.launch',
			reason: errorSummary(error),
		};
			throw error;
	}
	const provisioningSessions = {};
	for (const role of ['support', 'principal']) {
		const setupContext = await browser.newContext(); const setupPage = await setupContext.newPage();
		await login(setupPage, labels[role], mailUrl, apiUrl);
		const [session] = await sql`select id from auth.sessions where user_id=${users[role]} order by created_at desc limit 1`;
		assert.ok(session); provisioningSessions[role] = session.id;
		await setupContext.close();
	}
	const asVerifiedActor = (role, callback) => sql.begin(async tx => {
		await tx`set local role authenticated`;
		await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:users[role],session_id:provisioningSessions[role],role:'authenticated'})},true)`;
		return callback(tx);
	});
	await asVerifiedActor('support', tx => tx`select * from public.record_support_merchant_verification(${storeA},${users.merchant},'Synthetic merchant identity verified for local acceptance','acceptance-verify')`);
	await asVerifiedActor('principal', tx => tx`select * from public.bootstrap_verified_merchant(${storeA},${users.merchant},null,'acceptance-bootstrap')`);
	if (publicationLike) {
		receipt.checks.push('merchant provisioned through real verification/bootstrap SQL using real Auth support and principal sessions; identity facts are synthetic fixtures');
		const fixtureSessions = { operator: randomUUID(), merchant: randomUUID() };
		await sql`insert into auth.sessions(id,user_id) values(${fixtureSessions.operator},${users.operator}),(${fixtureSessions.merchant},${users.merchant})`;
		await sql`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${storeA},'synthetic browser compile' from pg_roles where rolname=${compilerRole}`;
		const people = { operator: { user: users.operator, session: fixtureSessions.operator }, merchant: { user: users.merchant, session: fixtureSessions.merchant } };
		const connectOne = target => postgres(target, { max: 1, prepare: false });
		publicationFixture = await stop.acquire(() => prepareKibblePublicationFixture({ admin: sql, connect: connectOne, connection: dbUrl, store: storeA, people, storefrontRoot: STOREFRONT_ROOT, receipt }), resource => resource.cleanup(), resource => { publicationFixture = resource; });
		const objects = r2ObjectBridge(runtime.getWorker('release-app-local-edge'));
		renderBridge = await stop.acquire(() => startRenderBridge({ storefrontRoot: STOREFRONT_ROOT, imageId: RENDERER_IMAGE_ID, output: OUTPUT, admin: sql, connect: connectOne, connection: dbUrl, store: storeA, objects }), resource => resource.close(), resource => { renderBridge = resource; });
		receipt.rendering = { imageId: RENDERER_IMAGE_ID, storefrontRoot: STOREFRONT_ROOT, storage: 'local miniflare R2 via harness-only ingress; not hosted R2', provider: 'synthetic deterministic no-cost answers' };
		// A hung step must fail the run (so the cleanup below executes) instead of parking forever.
		let deadline; const hung = new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('publication scope exceeded its 20 minute ceiling')), 20 * 60_000); });
		const journey = acceptanceScope === 'section' ? runSectionPublication : runPublicationJourneys;
		const stoppedPublication = demoHold.stopped.then(signal => { throw demoStopError(signal); });
		publicationRun = await stop.race(() => Promise.race([(async () => {
			const firstPublished = await journey({ runtime, browser, appUrl, login: (page, email) => login(page, email, mailUrl, apiUrl), labels, users, storeA, sql, objects, renderer: renderBridge, capture, receipt, OUTPUT }, terminalMultipleActive ? { multipleActive: true } : {});
			const restoreTarget = terminalCase === 'restore' ? firstPublished : null;
			const published = terminalCase === 'restore'
				? await runSectionPublication({ runtime, browser, appUrl, login: (page, email) => login(page, email, mailUrl, apiUrl), labels, users, storeA, sql, objects, renderer: renderBridge, capture: (page, name, ...args) => capture(page, `restore-current-${name}`, ...args), receipt, OUTPUT })
				: firstPublished;
			if (restoreTarget) assert.notEqual(published.published.tableVersion, restoreTarget.published.tableVersion, 'Restore fixture needs a later current publication and an earlier saved publication');
   if (acceptanceScope === 'section') {
    const activePublicationCases = process.env.AISLES_ACTIVE_PUBLICATION_CASES === '1';
	    const priorReadInitialDaysAgo = terminalCase === 'end' && !terminalQualifiedClose ? 20 : terminalQualifiedClose || terminalCase === 'close' || priorTerminalState === 'read' ? 90 : 20;
	    const terminalFaultTransport = terminalFault === terminalFaultModes[terminalCase] ? {
			call: async (action, clientId, runId, requestId) => {
				const target = terminalFaultTarget(terminalCase, clientId, runId);
				const worker = runtime.getWorker('release-app-local-edge');
				if (action === 'operation') {
					assert.ok(/^[\w-]{1,128}$/.test(requestId), 'operation diagnostic requires the admitted saved request ID');
					const response = await worker.fetch(`https://fixture.local/__acceptance/terminal-operation?${new URLSearchParams({ clientId, runId, requestId })}`);
					return { status: response.status, body: await response.json().catch(() => null) };
				}
				if (action === 'launch-status') {
					const response = await worker.fetch(`https://fixture.local/__acceptance/object?${new URLSearchParams({ key: `clients/${clientId}/runs/${runId}.json` })}`);
					return { status: response.status, body: await response.json().catch(() => null) };
				}
				if (action === 'reject-unrelated') {
					const response = await worker.fetch('https://fixture.local/__acceptance/terminal-fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'arm', ...target, key: `clients/${clientId}/runs/${randomUUID()}.status.json` }) });
					return { status: response.status, body: await response.json().catch(() => null) };
				}
				const response = action === 'status'
					? await worker.fetch(`https://fixture.local/__acceptance/terminal-fault?${new URLSearchParams(target)}`)
					: await worker.fetch('https://fixture.local/__acceptance/terminal-fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...target }) });
				return { status: response.status, body: await response.json().catch(() => null) };
			},
		} : null;
	    const prepareTerminalRequestBoundaries = async () => {
			assert.equal(terminalRequestBoundaries, true, 'request-boundary preparation is opt-in');
			const [principalSession] = await sql`select id from auth.sessions where user_id=${users.principal} and (not_after is null or not_after > clock_timestamp()) order by created_at desc limit 1`;
			assert.ok(principalSession?.id, 'request-boundary run requires the current principal local Auth session');
			const crossRunId = randomUUID();
			const seeded = await runtime.getWorker('release-app-local-edge').fetch('https://fixture.local/__acceptance/section-seed', {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ clientId: storeB, userId: users.principal, sessionId: principalSession.id, role: 'operator', runId: crossRunId }),
			});
			assert.equal(seeded.status, 200, 'request-boundary second synthetic store seed');
			const crossStore = await seeded.json();
			assert.equal(crossStore.runId, crossRunId, 'request-boundary second store exposes a distinct valid program object');
			assert.ok(crossStore.pointer?.snapshotId, 'request-boundary second store has a real Core pointer snapshot');
			const readJournal = async ({ clientId, runId }) => {
				assert.ok(uuid.test(clientId) && (runId === 'program-served' || uuid.test(runId)), 'request-boundary journal target is a valid synthetic store and program ID');
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/terminal-operations?${new URLSearchParams({ clientId, runId })}`);
				assert.equal(response.status, 200, 'request-boundary reads the real Core SQLite terminal journal');
				return response.json();
			};
			const readTerminalStatus = async ({ clientId, runId }) => {
				assert.ok(uuid.test(clientId) && (runId === 'program-served' || uuid.test(runId)), 'request-boundary terminal object target is a valid synthetic store and program ID');
				const response = await runtime.getWorker('release-app-local-edge').fetch(`https://fixture.local/__acceptance/object?${new URLSearchParams({ key: `clients/${clientId}/runs/${runId}.status.json` })}`);
				assert.equal(response.status, 200, 'request-boundary reads the raw Core terminal status object');
				return response.json();
			};
			const readConsoleRefusal = async ({ clientId, requestId }) => {
				const rows = await sql`select refusal_id,client_id,actor_user_id,actor_session_id,source,action,reason,request_id,refused_at from public.final_close_role_refusals where client_id=${clientId} and request_id=${requestId}`;
				return JSON.parse(JSON.stringify(rows));
			};
			receipt.consoleAuditAuthorityRaces = await verifyConsoleRefusalAuditAuthorityRaces({connection:dbUrl,store:storeA,users});
			const forgedEvent = randomUUID();
			const forgedBody = { p_event_id: forgedEvent, p_actor_user_id: users.principal, p_actor_session_id: principalSession.id, p_attempted_client_id: storeA, p_activity_client_id: storeA, p_action: 'controls_request', p_reason: 'invalid_request' };
			for (const key of [publicKey, 'deliberately-invalid-acceptance-key']) {
				const denied = await fetch(`${apiUrl}/rest/v1/rpc/record_console_refusal_audit`, { method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(forgedBody), signal: AbortSignal.timeout(5000) });
				assert.ok([401,403].includes(denied.status), 'anonymous or invalid credentials cannot assert Console HTTP provenance');
				await denied.arrayBuffer();
			}
			await assert.rejects(asVerifiedActor('principal', tx => tx`select public.record_console_refusal_audit(${forgedEvent}::uuid,${users.principal}::uuid,${principalSession.id}::uuid,${storeA},${storeA},'controls_request','invalid_request')`), /permission denied/);
			await assert.rejects(asVerifiedActor('principal', tx => tx`select * from public.console_refusal_audit limit 1`), /permission denied/);
			assert.equal((await sql`select event_id from public.console_refusal_audit where event_id=${forgedEvent}`).length, 0, 'forged HTTP/RPC event was not persisted');
			receipt.checks.push('Local real SQL denies browser raw reads and authenticated provenance forgery; anonymous and invalid API credentials are rejected');
			const readBoundaryAudit = async eventId => {
				if (!eventId) return [];
				assert.ok(uuid.test(eventId), 'HTTP refusal header contains a server event UUID');
				return JSON.parse(JSON.stringify(await sql`select * from public.console_refusal_audit where event_id=${eventId}`));
			};
			const withdrawPrincipalMembership = async () => {
				const [membership] = await sql`select role from public.memberships where client_id=${storeA} and user_id=${users.principal}`;
				assert.equal(membership?.role, 'principal', 'request-boundary withdrawal starts from the actual principal membership');
				await sql.begin(async tx => {
					assert.equal((await tx`select user_id from public.memberships where client_id=${storeA} and user_id=${users.support}`).length, 0, 'secondary synthetic principal has no prior store membership');
					await tx`insert into public.memberships (client_id,user_id,role) values (${storeA},${users.support},'principal')`;
					await tx`delete from public.memberships where client_id=${storeA} and user_id=${users.principal}`;
				});
				let restored = false;
				return async () => {
					if (restored) return;
					await sql.begin(async tx => {
						await tx`insert into public.memberships (client_id,user_id,role) values (${storeA},${users.principal},'principal')`;
						await tx`delete from public.memberships where client_id=${storeA} and user_id=${users.support} and role='principal'`;
					});
					restored = true;
				};
			};
			return {
				crossStore: { clientId: storeB, runId: crossRunId, snapshotId: crossStore.pointer.snapshotId },
				observerPage: published.pages.operator,
				expectedActor: { userId: users.principal, sessionId: principalSession.id },
				readJournal, readTerminalStatus, readConsoleRefusal, readBoundaryAudit, withdrawPrincipalMembership,
				captureActivity: async page => {
					await page.locator('.records tbody tr').first().waitFor({state:'visible'});
					await capture(page,'refusal-activity-desktop',1440,1000);await capture(page,'refusal-activity-phone',390,844);
					await sql`revoke execute on function public.read_console_refusal_activity(text,integer) from authenticated`;
					try {
						await page.getByRole('button',{name:'Reload',exact:true}).click();
						await page.getByText(/Console refusals could not be read\. Attempted/).waitFor({state:'visible'});
						assert.equal(await page.locator('.records tbody tr').count(),0,'unavailable Activity releases no stale rows');
						await capture(page,'refusal-activity-unavailable-phone',390,844);
					}finally{await sql`grant execute on function public.read_console_refusal_activity(text,integer) to authenticated`;}
				},
				limits: 'Second-store publication and pointer are set through installed Core Durable Object methods; its program and status objects are direct synthetic R2 starting facts. Membership withdrawal temporarily establishes a second task-owned synthetic principal, honors the SQL last-principal guard, and restores both original memberships. The refusal requests use real local Auth sessions and the Console/Core protected controls boundary. Local synthetic evidence does not pass Production criteria or prove browser clearing.',
			};
		};
	    const evidenceLoop = process.env.AISLES_EVIDENCE_LOOP === '1' ? evidenceLoopJourney({ sql, store: storeA, appUrl, capture, receipt }) : {};
	    const joined = await runSectionServed({ published, runtime, sql, store: storeA, served, objects, capture, receipt, OUTPUT, appUrl, ...evidenceLoop, priorTerminalState, multipleActive: terminalMultipleActive, initialDaysAgo: priorReadInitialDaysAgo, terminalAtProgramEnd: terminalCase === 'close' || terminalQualifiedClose, terminalAtCurrentTime: terminalCase === 'end' && !terminalQualifiedClose,
		    onTerminal: terminalCase ? async ({ page, started, priorTerminal, testClockOffsetMs }) => runTerminalConsequences({ mode: terminalCase, page: ['close', 'end'].includes(terminalCase) ? published.pages.principal : page, merchantPage: terminalLaterLaunch ? published.pages.merchant : null, rolePages: terminalRoleDenial ? { operator: published.pages.operator, merchant: published.pages.merchant, principal: published.pages.principal } : null, terminalRequestBoundaries: terminalRequestBoundaries ? await prepareTerminalRequestBoundaries() : null, appUrl, capture: async (page, name, width, height, scale = 1) => {
		     const dialog = page.locator('dialog[open]');
		     return await dialog.count() === 1 ? captureDialog({ page, dialog, name, width, height, scale, output: OUTPUT, receipt }) : capture(page, name, width, height, scale);
		    }, clientId: storeA, started, priorTerminal, restoreTarget, receipt, terminalFault: terminalFaultTransport, terminalRestart: terminalRestartTransport, terminalConcurrency: terminalConcurrencyTransport, terminalFreshAdmission: terminalFreshAdmissionTransport ? { ...terminalFreshAdmissionTransport, negative: terminalFreshAdmissionNegative, submissionOrder: terminalFreshAdmissionOrder } : null, terminalRoleDenial: terminalRoleDenialTransport, qualifiedClose: terminalQualifiedClose, terminalLaterLaunch, testClockOffsetMs }) : undefined,
	     onRunning: activePublicationCases ? async ({ page, started, pointerNow }) => {
      // The current preview intentionally disables a second click after it is live. This is the same authenticated
      // Console endpoint and exact saved review/source from that browser-established publication; it proves Core's
      // compatible-publication branch without manufacturing a publication, section run, or evidence row.
      const before = await pointerNow();
      const compatibleBody = { action: 'publish', requestId: randomUUID(), reviewId: published.published.reviewId, source: published.published.source, expectedSnapshotId: before.snapshotId };
      const compatibleResponse = await page.request.post(appUrl(`/stores/${storeA}/controls`), { headers: { origin: appUrl().slice(0, -1), 'content-type': 'application/json' }, data: compatibleBody });
      const compatible = await compatibleResponse.json();
      assert.equal(compatibleResponse.status(), 200, JSON.stringify(compatible));
      assert.equal(compatible.ok, true, JSON.stringify(compatible));
      assert.equal(compatible.state.pointer.tableVersion, before.tableVersion, 'compatible publication must preserve the selected table');
      assert.deepEqual(compatible.state.pointer.zoneTests, before.zoneTests, 'compatible publication must preserve the active test pointer');
      const incompatible = await runSectionPublication({ runtime, browser, appUrl, login: (page, email) => login(page, email, mailUrl, apiUrl), labels, users, storeA, sql, objects, renderer: renderBridge, capture: (page, name, ...args) => capture(page, `active-${name}`, ...args), receipt, OUTPUT }, {
       expectPublishRefusal: 'running_test_changed', activeTableVersion: compatible.state.pointer.tableVersion, activeZoneTests: compatible.state.pointer.zoneTests,
      });
      assert.equal(incompatible.published.applied, false, 'changed running-test publication is refused');
      const after = await pointerNow();
      assert.equal(after.tableVersion, compatible.state.pointer.tableVersion, 'incompatible publication must not change the live table');
      assert.deepEqual(after.zoneTests, compatible.state.pointer.zoneTests, 'incompatible publication must not abort the active test');
      return {
       compatible: { status: compatibleResponse.status(), requestId: compatibleBody.requestId, tableVersion: compatible.state.pointer.tableVersion, zoneTests: compatible.state.pointer.zoneTests },
       incompatible: { reason: incompatible.published.reason, attemptedTableVersion: incompatible.published.tableVersion, retainedTableVersion: after.tableVersion, retainedZoneTests: after.zoneTests },
       activeRunId: started.runId,
      };
     } : undefined,
    });
    if (merchantApprovalFeedback) receipt.merchantSectionApprovalFeedback = await verifyMerchantSectionApprovalFeedback({ page: published.pages.merchant, appUrl, clientId: storeA, zoneId: `${receipt.terminalConsequences.after.sections[0].admission.pageType}.${receipt.terminalConsequences.after.sections[0].admission.zoneId}`, capture });
    if (process.env.AISLES_HISTORY_REPUBLICATION === '1') {
     const later = await runSectionPublication({ runtime,browser,appUrl,login:(page,email)=>login(page,email,mailUrl,apiUrl),labels,users,storeA,sql,objects,renderer:renderBridge,capture:(page,name,...args)=>capture(page,'later-'+name,...args),receipt,OUTPUT });
     assert.notEqual(later.published.tableVersion,published.published.tableVersion,'later publication must change table identity');
     const comparisons=[];
     for (const old of [joined.historical.preStart,joined.historical.duringTest]) {
      const page=later.pages.operator;
      const response=await page.goto(appUrl(`/stores/${storeA}/sessions/${encodeURIComponent(old.sessionId)}`),{waitUntil:'domcontentloaded'});
      assert.equal(response.status(),200);await page.getByText('Reconstructed from the saved published preview. Shopper-specific content may differ.',{exact:true}).first().waitFor();
      const text=(await page.locator('main').innerText()).replace(/\s+/g,' ');
      assert.equal(sha(text),old.traceTextSha256,'later publication must not change old trace text');
      await capture(page,'after-new-publication-'+old.label,1440,900);
      comparisons.push({sessionId:old.sessionId,originalTableVersion:old.pointer.tableVersion,traceTextSha256:sha(text),unchanged:true});
     }
     receipt.historicalAfterPublication={priorTableVersion:published.published.tableVersion,laterTableVersion:later.published.tableVersion,comparisons};
    }
   }
			return published;
		})(), hung, stoppedPublication]).finally(() => clearTimeout(deadline)));
	}
	if (!publicationLike) {
	if (acceptanceScope === 'domain') {
		await sql`insert into measurement.outcomes(client_id,order_ref,joined_by,placed_at,value,currency,status,matures_at,source,expires_at) values(${storeA},'synthetic-join-proof','token',clock_timestamp(),1,'USD','pending',clock_timestamp(),'webhook',clock_timestamp()+interval '1 day')`;
		const fixtureSessions = { operator: randomUUID(), merchant: randomUUID(), principal: provisioningSessions.principal, support: provisioningSessions.support };
		await sql`insert into auth.sessions(id,user_id) values(${fixtureSessions.operator},${users.operator}),(${fixtureSessions.merchant},${users.merchant})`;
		await sql`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${storeA},'synthetic browser compile' from pg_roles where rolname=${compilerRole}`;
		domainFixture = await preparePositiveDomainFixture({ admin: sql, connect: target => postgres(target, { max: 1, prepare: false }), connection: dbUrl, store: storeA, people: Object.fromEntries(Object.entries(users).map(([role, user]) => [role, { user, session: fixtureSessions[role] }])), receipt });
		const seed = await runtime.getWorker('release-app-local-edge').fetch('https://fixture.local/__acceptance/domain-seed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId: storeA, ...domainFixture.edge }) });
		assert.equal(seed.status, 200); receipt.checks.push('fixture-only local R2/KV/Pointer setup for synthetic positive domain journeys');
	}
	receipt.checks.push('merchant provisioned through real verification/bootstrap SQL using real Auth support and principal sessions; identity facts are synthetic fixtures');
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }); context.setDefaultTimeout(10000); const page = await context.newPage(); page.on('pageerror', error => (receipt.pageErrors ??= []).push(errorSummary(error))); 
	await login(page, labels.operator, mailUrl, apiUrl);
	await page.getByRole('link', { name: new RegExp(`Acceptance A`) }).click();
	await storeHeading(page, /Acceptance A/);
	if (acceptanceScope === 'domain') await runPositiveDomainJourneys({ page, clientId: storeA, role: 'operator', url: appUrl, capture, receipt });
	await capture(page, 'operator-desktop', 1440, 900);
	await capture(page, 'operator-phone', 390, 844);
	await capture(page, 'operator-phone-text200', 390, 844, 2);
	await page.getByRole('button', { name: 'Menu', exact: true }).click();
	await page.getByRole('link', { name: 'Switch store' }).click(); await page.getByRole('heading', { name: 'Choose a store' }).waitFor();
	await page.getByRole('link', { name: new RegExp(`Acceptance B`) }).click(); await storeHeading(page, /Acceptance B/);
	await page.goBack(); await page.getByRole('heading', { name: 'Choose a store' }).waitFor();
	await page.goto(appUrl(`/stores/${storeA}`), {waitUntil:'domcontentloaded'}); await storeHeading(page, /Acceptance A/);
	await page.getByRole('button', {name:/^(Turn program off|Keep program off|Hold program off|New program hold)$/}).click();
	await page.getByRole('dialog').waitFor();
	await page.keyboard.press('Escape');
	assert.equal(await page.getByRole('dialog').count(),0);
	assert.equal(await page.getByRole('button',{name:/^(Turn program off|Keep program off|Hold program off|New program hold)$/}).evaluate(el=>el===document.activeElement),true);
	await page.getByRole('button', {name:/^(Turn program off|Keep program off|Hold program off|New program hold)$/}).click();
	const offResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/stores/${storeA}/controls` && response.request().method()==='POST');
	await page.getByRole('dialog').getByRole('button',{name:/^(Turn program off|Keep program off|Hold program off|New program hold)$/}).click();
	const off=await offResponse;assert.equal(off.status(),200);assert.equal((await off.json()).ok,true);
	const readback=await context.request.get(appUrl(`/api/stores/${storeA}/context`));assert.equal(readback.status(),200);assert.equal((await readback.json()).controls.pointer.program,'off');
	await page.getByRole('button',{name:'Keep program off',exact:true}).waitFor();
	receipt.checks.push('keyboard emergency-off dialog cancel/focus return', 'real browser program-off POST persisted to local Durable Object and separately read back; storefront effect unobserved');
	receipt.checks.push('J01 operator real magic-link login and callback', 'store switch and Back', 'desktop/phone/text200 captures and overflow checks');
	if (acceptanceScope === 'full') await captureDestinations(page,storeA,'operator');
	for (const role of ['merchant', 'principal']) {
		const roleContext = await browser.newContext(); roleContext.setDefaultTimeout(10000); const rolePage = await roleContext.newPage(); rolePage.on('pageerror', error => (receipt.pageErrors ??= []).push(errorSummary(error)));
		await login(rolePage, labels[role], mailUrl, apiUrl);
		await rolePage.getByRole('link', { name: /Acceptance A/ }).click();
		await storeHeading(rolePage, /Acceptance A/);
        if (acceptanceScope === 'reports' && role === 'principal') {
          const seed=await runtime.getWorker('release-app-local-edge').fetch('https://fixture.local/__acceptance/report-seed',{method:'POST',body:JSON.stringify({action:'seed',clientId:storeA})});
          assert.equal(seed.status,200);
          await runReportJourney({page:rolePage,clientId:storeA,url:appUrl,capture,receipt,output:OUTPUT});
          const endStore=randomUUID();created.stores.push(endStore);
          await sql`insert into public.clients(id,name,kind) values(${endStore},'Acceptance End · Mock — synthetic data','reference')`;
          await sql`insert into public.memberships(client_id,user_id,role) values(${endStore},${users.principal},'principal')`;
          const endSeed=await runtime.getWorker('release-app-local-edge').fetch('https://fixture.local/__acceptance/report-seed',{method:'POST',body:JSON.stringify({action:'seed',clientId:endStore})});
          assert.equal(endSeed.status,200);const endRun=await endSeed.json();
          await runEndJourney({page:rolePage,clientId:endStore,runId:endRun.run.runId,url:appUrl,capture,receipt,output:OUTPUT});
          const sectionStore=randomUUID();created.stores.push(sectionStore);
          await sql`insert into public.clients(id,name,kind) values(${sectionStore},'Acceptance Sections · Mock — synthetic data','reference')`;
          await sql`insert into public.memberships(client_id,user_id,role) values(${sectionStore},${users.principal},'principal')`;
          const sectionSeed=await runtime.getWorker('release-app-local-edge').fetch('https://fixture.local/__acceptance/section-seed',{method:'POST',body:JSON.stringify({clientId:sectionStore,userId:users.principal,sessionId:randomUUID(),role:'operator'})});
          assert.equal(sectionSeed.status,200,await sectionSeed.clone().text());
          const sectionFacts=await sectionSeed.json();receipt.sectionHistory=await seedSectionShopperHistory({sql,clientId:sectionStore,pointer:sectionFacts.pointer});
          await runSectionJourney({page:rolePage,clientId:sectionStore,url:appUrl,capture,receipt,output:OUTPUT});
          receipt.provisioned.stores=4;receipt.provisioned.fixtureIds.endStore=endStore;receipt.provisioned.fixtureIds.sectionStore=sectionStore;
          await rolePage.goto(appUrl(`/stores/${storeA}/program`),{waitUntil:'domcontentloaded'});
        }
		if (acceptanceScope === 'domain') await runPositiveDomainJourneys({ page: rolePage, clientId: storeA, role, url: appUrl, capture, receipt });
		await capture(rolePage, `${role}-desktop`, 1440, 900);
		if (acceptanceScope === 'full') await captureDestinations(rolePage,storeA,role);
		const denied = await roleContext.request.get(appUrl(`/stores/${storeB}`));
		assertDenied(denied.status(), await denied.text(), `Acceptance B · Mock — synthetic data`);
		const crossWrite=await roleContext.request.post(appUrl(`/stores/${storeB}/controls`),{headers:{origin:appUrl().slice(0,-1)},data:{action:'programOff',requestId:randomUUID(),expectedSnapshotId:null}});
		assertDenied(crossWrite.status(),await crossWrite.text(),`Acceptance B · Mock — synthetic data`);
		if(role==='principal') {
		 const [session]=await sql`select id from auth.sessions where user_id=${users.principal} order by created_at desc limit 1`;
		 await sql`delete from auth.sessions where id=${session.id}`;
		 const revokedSession=await rolePage.reload({waitUntil:'domcontentloaded'});
		 assertDenied(revokedSession.status(),await revokedSession.text(),`Acceptance A · Mock — synthetic data`);
		 receipt.checks.push('current Auth session revocation denied protected principal page despite existing browser cookies');
		}
		receipt.checks.push(`${role} real magic-link login and cross-store read/write denial`);
		await roleContext.close();
	}
	if (acceptanceScope === 'domain') recordPublicationRollbackBoundary(receipt, null);
	await sql`delete from public.memberships where client_id=${storeA} and user_id=${users.operator}`;
	const revoked = await page.reload({waitUntil:'domcontentloaded'});
	assertDenied(revoked.status(), await revoked.text(), `Acceptance A · Mock — synthetic data`);
	await page.getByText('Store access could not be verified.').waitFor();
	const anonymous = await browser.newContext(); const foreign = await anonymous.newPage();
	await foreign.goto(appUrl(`/stores/${storeA}`), {waitUntil:'domcontentloaded'}); await foreign.getByRole('heading', { name: 'Sign in' }).waitFor();
	await anonymous.close();
	await page.goto(appUrl(`/stores/${storeB}`), {waitUntil:'domcontentloaded'});await storeHeading(page,/Acceptance B/);
	await page.goto(appUrl('/stores'), {waitUntil:'domcontentloaded'}); await page.getByRole('button', { name: 'Sign out' }).click(); await page.getByRole('heading', { name: 'Sign in' }).waitFor();
	await page.goBack({waitUntil:'domcontentloaded'});await page.getByRole('heading',{name:'Sign in'}).waitFor();
	assert.equal(/Acceptance [AB]/.test(await page.locator('body').innerText()),false);
	const signedOutRead=await context.request.get(appUrl(`/stores/${storeB}`),{maxRedirects:0});
	assert.equal(signedOutRead.status(),303);assert.equal(new URL(signedOutRead.headers().location,appUrl()).pathname,'/login');assert.equal((await signedOutRead.text()).includes('Acceptance B'),false);
	const signedOutWrite=await context.request.post(appUrl(`/stores/${storeB}/controls`),{maxRedirects:0,headers:{origin:appUrl().slice(0,-1)},data:{action:'programOff',requestId:randomUUID(),expectedSnapshotId:null}});
	assert.equal(signedOutWrite.status(),303);assert.equal(new URL(signedOutWrite.headers().location,appUrl()).pathname,'/login');assert.equal((await signedOutWrite.text()).includes('Acceptance B'),false);
	receipt.checks.push('Back after sign out showed no protected store; signed-out protected read and write denied');
	await page.getByLabel('Email address').focus(); assert.equal(await page.getByLabel('Email address').evaluate(el => el === document.activeElement), true);
	await page.keyboard.press('Tab'); assert.equal(await page.getByRole('button', { name: 'Email me a sign-in link' }).evaluate(el => el === document.activeElement), true);
	receipt.checks.push('current membership removal denied protected store', 'independent browser context was unauthenticated', 'UI sign out', 'keyboard email-to-submit focus');
	}
	const failedSteps = (receipt.steps ?? []).filter(step => step.status === 'failed');
	if (failedSteps.length) { receipt.outcome = 'failed'; receipt.error = `failed steps: ${failedSteps.map(step => step.name).join('; ')}`; }
	else if (terminalRequestBoundaries) {
		const verdict = receipt.terminalConsequences?.requestBoundaries?.verdict;
		assert.ok(verdict, 'request-boundary mode requires its explicit evidence verdict');
		receipt.outcome = verdict.outcome;
		if (verdict.outcome === 'blocked') {
			receipt.error = 'Required durable refusal audit evidence is incomplete; local mutation safety is separately recorded.';
			process.exitCode = 2;
		}
	} else receipt.outcome = 'passed';
	if (demoHoldMs > 0 && receipt.outcome === 'passed') {
		receipt.demo = { localOnly: true, holdUntil: new Date(Date.now() + demoHoldMs).toISOString(), appUrl: appUrl(), actors: labels, store: storeA };
		// Transfer only this rehearsal's synthetic sessions into its dedicated
		// recording guest. No everyday browser profile or provider login is read.
		receipt.demo.recordingSessions = {};
		for (const browserContext of browser.contexts()) {
			const authority = await browserContext.request.get(appUrl(`/api/stores/${storeA}/context`), { maxRedirects: 0 });
			if (authority.status() !== 200) continue;
			const current = await authority.json();
			if (current.store?.clientId !== storeA || !['operator', 'principal'].includes(current.store?.role)) continue;
			const role = current.store.role, path = `recording-session-${role}.json`;
			await writeFile(resolve(OUTPUT, path), JSON.stringify({ schemaVersion: 1, synthetic: true, production: false, clientId: storeA, role, runId, storageState: await browserContext.storageState() }), { mode: 0o600 });
			receipt.demo.recordingSessions[role] = path;
		}
		await writeFile(resolve(OUTPUT, 'live-demo.json'), JSON.stringify(receipt, null, 2));
		console.log(JSON.stringify({ demo: 'ready', url: appUrl(), store: storeA, actors: labels, holdUntil: receipt.demo.holdUntil }));
		await demoHold.wait(demoHoldMs);
		if (demoHold.stopSignal) { receipt.demo.stopRequestedAt = new Date().toISOString(); receipt.demo.stopSignal = demoHold.stopSignal; }
	}
	} catch (error) {
		if (isDemoStop(error) || demoHold.stopSignal) {
			receipt.outcome = 'stopped';
			receipt.stopRequestedAt = new Date().toISOString();
			receipt.stopSignal = demoHold.stopSignal;
		} else {
			receipt.outcome = 'failed'; receipt.error = errorSummary(error);
		for (const [index, failedPage] of (browser?.contexts().flatMap(context => context.pages()) ?? []).entries()) {
		if (new URL(failedPage.url()).pathname.startsWith('/stores/')) {
			receipt.failurePage = { path: new URL(failedPage.url()).pathname, text: (await failedPage.locator('body').innerText()).slice(0, 12000) };
			await failedPage.screenshot({ path: resolve(OUTPUT, `failure-${index}.png`), fullPage: false });
		}
	}
		receipt.runtimeErrors = runtime?.getLogs().filter(log => /error|exception/i.test(JSON.stringify(log))).map(log => ({...log, message: String(log.message).replace(/([?&](?:code|token|token_hash|access_token|refresh_token)=)[^&\s"']+/gi,'$1[omitted]')}));
		console.error(JSON.stringify({runtimeErrors: receipt.runtimeErrors, currentLoginRole: receipt.currentLoginRole, returnErrors:receipt.returnErrors}));
		throw error;
		}
	} finally {
		terminalConcurrencyBarrier?.cleanup();
		terminalConcurrencyBarrier = null;
		try { await stop.finishStopCleanup(12_000); }
		catch (error) { stopCleanupError = errorSummary(error); process.exitCode = 1; }
		if (!stoppedCleanup) {
			if (browser) await browser.close();
			if (domainFixture) await domainFixture.cleanup();
			if (renderBridge) await renderBridge.close();
			if (publicationFixture) await publicationFixture.cleanup();
		}
		receipt.retainedFixtures = created;
	// This task owns the entire disposable stack. Preserve fixtures and immutable audit rows
	// together until stack disposal; never disable production guards to delete a subset.
		if (!stoppedCleanup) {
			if (proxy) await new Promise(resolveClose => proxy.close(resolveClose));
			if (runtime) await runtime.close();
			if (ingestRole) { await sql.unsafe(`revoke aisles_ingest from ${ingestRole}`).catch(() => {}); await sql.unsafe(`drop role if exists ${ingestRole}`).catch(() => {}); }
			if (publisherRole) { await sql.unsafe(`revoke aisles_publisher from ${publisherRole}`); await sql.unsafe(`drop role ${publisherRole}`); }
			if (compilerRole) { await sql`delete from private.compile_service_bindings where connection_identity=${compilerRole}`; await sql.unsafe(`revoke aisles_compile from ${compilerRole}`); await sql.unsafe(`drop role ${compilerRole}`); }
			if (reporterRole) { await sql.unsafe(`revoke aisles_reporter from ${reporterRole}`).catch(() => {}); await sql.unsafe(`drop role ${reporterRole}`).catch(() => {}); }
			if (sql) await sql.end({ timeout: 2 });
		}
	if (stopCleanupError) {
		receipt.cleanupError = stopCleanupError;
		receipt.cleanup.push('demo resource cleanup failed or exceeded its deadline; owner must verify shutdown');
	} else receipt.cleanup.push('browser, proxy and local Worker runtime stopped; synthetic rows retained only in the task-owned disposable database');
	receipt.finishedAt = new Date().toISOString();
	await writeFile(resolve(OUTPUT, 'receipt.json'), JSON.stringify(receipt, null, 2));
}
}

await runJourney();
