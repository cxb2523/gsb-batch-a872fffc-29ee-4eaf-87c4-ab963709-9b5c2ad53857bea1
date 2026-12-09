#!/usr/bin/env node
/*
 * Preview list tests: thumbnails, frame budget, selection state, late materials and resource cleanup.
 *
 *   node tests/run-preview.mjs              headless
 *   node tests/run-preview.mjs --headful
 *
 * Opens tests/preview.html, drives the preview overlay through the engine, and checks what the task asks for:
 * thumbnails within 3 s, no frame over 50 ms while scrolling, a row always showing its current state, a late
 * material never overwriting a newer one, nothing written after close, and textures/bitmaps returning to their
 * baseline across repeated open/close cycles. Needs Chrome 126 or newer.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { failureCount, poll, report, serve, sleep } from './common.mjs';

const HEADFUL = process.argv.includes('--headful');

function findChrome() {
	if (process.env.CHROME)
		return process.env.CHROME;
	const candidates = process.platform === 'win32' ? [
		path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
		'C:/Program Files/Google/Chrome/Application/chrome.exe',
		'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
	] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
		: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
	return candidates.find(p => fs.existsSync(p));
}

class DevTools {
	constructor(child) {
		this.nextId = 0;
		this.pending = new Map();
		this.listeners = new Set();
		this.input = child.stdio[3];
		let buffered = Buffer.alloc(0);
		child.stdio[4].on('data', chunk => {
			buffered = Buffer.concat([buffered, chunk]);
			let end;
			while ((end = buffered.indexOf(0)) >= 0) {
				const message = JSON.parse(buffered.subarray(0, end).toString('utf8'));
				buffered = buffered.subarray(end + 1);
				this.dispatch(message);
			}
		});
	}

	dispatch(message) {
		if (message.id && this.pending.has(message.id)) {
			const { resolve, reject, method } = this.pending.get(message.id);
			this.pending.delete(message.id);
			if (message.error)
				reject(new Error(`${method}: ${message.error.message}`));
			else
				resolve(message.result);
			return;
		}
		for (const listener of this.listeners)
			listener(message);
	}

	send(method, params = {}, sessionId) {
		const id = ++this.nextId;
		this.input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
		return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
	}

	on(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

async function evaluate(devtools, sessionId, expression) {
	const result = await devtools.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
	if (result.exceptionDetails)
		throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
	return result.result.value;
}

async function main() {
	const chrome = findChrome();
	if (!chrome) {
		console.error('Chrome not found. Set the CHROME environment variable.');
		process.exit(2);
	}
	const server = await serve();
	const base = `http://127.0.0.1:${server.address().port}`;
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'webglripper-preview-profile-'));
	// Chrome 158 refuses remote debugging unless the data directory already exists
	fs.mkdirSync(profile, { recursive: true });
	const child = spawn(chrome, [
		`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-swiftshader', '--no-first-run',
		'--no-default-browser-check', '--disable-search-engine-choice-screen', '--js-flags=--expose-gc',
		...(HEADFUL ? [] : ['--headless=new']), 'about:blank'
	], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
	const devtools = new DevTools(child);
	try {
		const { targetId } = await devtools.send('Target.createTarget', { url: 'about:blank' });
		const { sessionId } = await devtools.send('Target.attachToTarget', { targetId, flatten: true });
		await devtools.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
		const errors = [];
		devtools.on(message => {
			if (message.sessionId !== sessionId)
				return;
			if (message.method === 'Runtime.exceptionThrown')
				errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
		});
		await devtools.send('Runtime.enable', {}, sessionId);
		await devtools.send('Page.enable', {}, sessionId);
		await devtools.send('Page.navigate', { url: `${base}/tests/preview.html?meshes=48&size=64` }, sessionId);
		const ready = await poll(() => evaluate(devtools, sessionId, 'window.ready === true'), 20000);
		if (!ready) {
			report('preview test page loaded', false, errors.slice(0, 5));
			throw new Error('the page did not load');
		}
		await previewTests(devtools, sessionId, errors);
	} catch (err) {
		report('preview test runner', false, err.stack || String(err));
	} finally {
		await devtools.send('Browser.close').catch(() => {});
		child.kill();
		server.close();
	}
	console.log(failureCount() ? `\n${failureCount()} failure(s)` : '\nAll preview tests passed');
	process.exit(failureCount() ? 1 : 0);
}

/* The preview's shadow root is closed, so the overlay hands the test its rows (window.__WEBGLRIPPER_TEST__.rows).
 * A rendered mesh thumbnail has transparent corners, while the flat color fallback fills every pixel; that is how the
 * test tells a real picture from a placeholder. */
const PROBE = `
	(() => {
		window.readRows = () => {
			const items = (window.__WEBGLRIPPER_TEST__ && window.__WEBGLRIPPER_TEST__.rows) || [];
			return items.map((item, index) => {
				const thumb = item.thumb;
				const size = thumb.width;
				const pixels = size ? thumb.getContext('2d').getImageData(0, 0, size, size).data : new Uint8ClampedArray(4);
				let opaque = 0, painted = 0;
				const sum = [0, 0, 0];
				for (let i = 0; i < pixels.length; i += 4) {
					if (pixels[i + 3] > 8) painted++;
					if (pixels[i + 3] > 200) opaque++;
					sum[0] += pixels[i]; sum[1] += pixels[i + 1]; sum[2] += pixels[i + 2];
				}
				const count = Math.max(1, pixels.length / 4);
				const rect = item.row.getBoundingClientRect();
				const list = item.row.parentElement;
				const box = list ? list.getBoundingClientRect() : { top: 0, bottom: innerHeight };
				return { index, width: size, opaque, painted, total: count, color: sum.map(v => Math.round(v / count)),
					checked: item.checkbox.checked, off: item.row.classList.contains('off'), rendered: item.rendered,
					visible: rect.bottom > box.top && rect.top < box.bottom, row: item.row };
			});
		};
		window._rowClick = (index) => (window.__WEBGLRIPPER_TEST__.rows[index] || {}).row.click();
		window.closePreviewByEscape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		window.closePreview = () => window.__WEBGLRIPPER_TEST__.close();
		window.previewHosts = () => Array.from(document.querySelectorAll('webglripper-ui')).filter(n => n.className !== 'hint-host').length;
	})()
`;

async function previewTests(devtools, sessionId, errors) {
	await evaluate(devtools, sessionId, PROBE);
	await evaluate(devtools, sessionId, `(() => {
		window.frames = [];
		let last = 0;
		window.ticking = true;
		const tick = (now) => {
			if (last) frames.push(now - last);
			last = now;
			if (window.ticking) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	})()`);

	// ---- 1. Thumbnails appear within 3 s, on screen first ------------------------------------------------
	// A row on screen counts as painted when the preview drew its mesh picture (rendered), not the flat placeholder;
	// a row off screen shows its texture (or color) and is rendered when it scrolls into view.
	const opening = await evaluate(devtools, sessionId, `(async () => {
		const data = await window.makeData(48, 0);
		window.previewData = data;
		window.previewOpen = window.openPreview(data);
		const start = performance.now();
		let visibleAt = null, picturesAt = null;
		while (performance.now() - start < 8000) {
			const rows = window.readRows();
			if (!rows.length) { await new Promise(r => setTimeout(r, 20)); continue; }
			const visible = rows.filter(r => r.visible);
			if (visibleAt === null && visible.length && visible.every(r => r.rendered))
				visibleAt = performance.now() - start;
			// every row has some picture: rendered, or the texture that stands in for it off screen
			if (picturesAt === null && rows.length === 48 && rows.every(r => r.rendered || r.painted > 0))
				picturesAt = performance.now() - start;
			if (visibleAt !== null && picturesAt !== null) break;
			await new Promise(r => setTimeout(r, 25));
		}
		const rows = window.readRows();
		return { rows: rows.length, visibleCount: rows.filter(r => r.visible).length, visibleAt: Math.round(visibleAt), picturesAt: Math.round(picturesAt),
			rendered: rows.filter(r => r.rendered).length, withPicture: rows.filter(r => r.rendered || r.painted > 0).length };
	})()`);
	report('the list shows every mesh', opening.rows === 48, opening);
	report('the rows on screen are drawn as thumbnails within 3 s', opening.visibleAt !== null && opening.visibleAt < 3000, opening);
	report('every row has a picture within 3 s', opening.withPicture === 48 && opening.picturesAt !== null && opening.picturesAt < 3000, opening);

	// Scrolling the rest into view renders them too, so no row is left with a placeholder
	const scrolled = await evaluate(devtools, sessionId, `(async () => {
		const rows = window.readRows();
		const list = rows[0].row.parentElement;
		const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
		const start = performance.now();
		let allAt = null;
		while (performance.now() - start < 6000) {
			// One screenful at a time, waiting for frames so IntersectionObserver sees each row
			for (let top = 0; top <= list.scrollHeight - list.clientHeight + list.clientHeight; top += Math.max(1, list.clientHeight - 40)) {
				list.scrollTop = Math.min(top, list.scrollHeight - list.clientHeight);
				await frame();
			}
			await new Promise(r => setTimeout(r, 200));
			const now = window.readRows();
			if (now.every(r => r.rendered)) { allAt = performance.now() - start; break; }
		}
		list.scrollTop = 0;
		await frame();
		return { allAt, rendered: window.readRows().filter(r => r.rendered).length };
	})()`);
	report('every row is rendered once it has been scrolled into view', scrolled.rendered === 48, scrolled);

	// ---- 2. Unchecking a row updates its picture right away, and checking brings it back ------------------
	const toggled = await evaluate(devtools, sessionId, `(async () => {
		const before = window.readRows().find(r => r.index === 0);
		window._rowClick(0);
		let changedAt = null;
		const start = performance.now();
		while (performance.now() - start < 1000) {
			await new Promise(r => setTimeout(r, 20));
			const after = window.readRows().find(r => r.index === 0);
			if (after.checked === false && after.off === true && after.color.join() !== before.color.join()) {
				changedAt = performance.now() - start;
				break;
			}
		}
		window._rowClick(0);
		const start2 = performance.now();
		let backAt = null;
		while (performance.now() - start2 < 1000) {
			await new Promise(r => setTimeout(r, 20));
			const now = window.readRows().find(r => r.index === 0);
			if (now.checked === true && now.off === false && now.rendered) {
				backAt = performance.now() - start2;
				break;
			}
		}
		return { uncheckedAt: changedAt, checkedAt: backAt };
	})()`);
	report('unchecking a row replaces its picture at once', toggled.uncheckedAt !== null && toggled.uncheckedAt < 500, toggled);
	report('checking a row brings its picture back at once', toggled.checkedAt !== null && toggled.checkedAt < 500, toggled);

	// ---- 3. Scrolling the list keeps every frame under 50 ms --------------------------------------------
	const scroll = await evaluate(devtools, sessionId, `(async () => {
		const rows = window.readRows();
		const list = rows.length ? rows[0].row.parentElement : null;
		if (!list) return { error: 'no list' };
		const before = frames.length;
		for (let i = 0; i < 40; i++) {
			list.scrollTop = i < 20 ? i * 90 : (40 - i) * 90;
			await new Promise(r => requestAnimationFrame(() => r()));
		}
		await new Promise(r => setTimeout(r, 300));
		const times = frames.slice(before).sort((a, b) => a - b);
		return { count: times.length, max: times.length ? Math.round(times[times.length - 1]) : null, p95: times.length ? Math.round(times[Math.floor(times.length * 0.95)]) : null,
			scrollHeight: list.scrollHeight, clientHeight: list.clientHeight };
	})()`);
	report('the list scrolls without a frame over 50 ms', scroll.max !== null && scroll.max <= 50, scroll);
	report('the list really scrolled', scroll.scrollHeight > scroll.clientHeight, scroll);

	// ---- 4. A late, older material never overwrites a newer one -----------------------------------------
	// Two normal maps for the same mesh, the older one slow to decode; the newer one must win.
	const late = await evaluate(devtools, sessionId, `(async () => {
		const view = window.__WEBGLRIPPER_TEST__.previewView;
		if (!view) return { error: 'no open view' };
		const patch = (texture) => ({ normalTexture: texture });
		const older = await window.makeTexture(200);
		const newer = await window.makeTexture(20);
		window.slowDecode(older);
		window.engineViewer.viewer('update')(1, patch(older));
		await new Promise(r => setTimeout(r, 40));
		window.slowDecode(newer);
		window.engineViewer.viewer('update')(1, patch(newer));
		await new Promise(r => setTimeout(r, 1800));
		const entry = view.meshes[1];
		const decoded = entry.textures && entry.textures.get('normalTexture');
		const row = window.readRows().find(r => r.index === 1);
		return { sourceBlob: entry.source.normalTexture === newer ? 'newer' : entry.source.normalTexture === older ? 'older' : 'other',
			loaded: decoded ? (decoded.blob === newer ? 'newer' : 'older') : 'none',
			rowRendered: row && row.rendered, version: entry.version, liveTextures: view.liveTextures,
			loadedKeys: Array.from(entry.loaded.keys()), textureKeys: entry.textures ? Array.from(entry.textures.keys()) : [],
			disposed: view.disposed, gl: !!view.gl };
	})()`);
	report('the newer material wins over a late older one', late.sourceBlob === 'newer' && late.loaded === 'newer', late);

	// ---- 5. Escape closes; work still in flight writes nothing ------------------------------------------
	const closing = await evaluate(devtools, sessionId, `(async () => {
		const view = window.__WEBGLRIPPER_TEST__.previewView;
		if (!view) return { error: 'no open view' };
		const slow = await window.makeTexture(90);
		window.slowDecode(slow);
		window.engineViewer.viewer('update')(2, { normalTexture: slow });
		await new Promise(r => setTimeout(r, 100));
		window.closePreviewByEscape();
		await new Promise(r => setTimeout(r, 100));
		const hosts = window.previewHosts();
		const disposed = window.__WEBGLRIPPER_TEST__.previewView === null;
		// Wait past the slow decode: nothing may be written to the dead view, and the preview must not come back
		await new Promise(r => setTimeout(r, 1600));
		return { hosts, disposed, hostsLater: window.previewHosts(), viewLater: window.__WEBGLRIPPER_TEST__.previewView !== null,
			lateTextures: view.liveTextures, thumbnails: view.thumbnails.length, disposedFlag: view.disposed,
			normalAfter: view.meshes[2].normalTexture || null };
	})()`);
	report('Escape closes the preview', closing.hosts === 0 && closing.disposed, closing);
	report('a decode finishing after close writes nothing and the preview stays closed',
		closing.hostsLater === 0 && !closing.viewLater && closing.lateTextures === 0 && closing.thumbnails === 0 && closing.disposedFlag === true, closing);

	// ---- 6. Ten open/close cycles: peak memory bounded, textures and bitmaps back to baseline -----------
	// The live texture count is sampled while each preview is open (the high-water mark) and the JS heap after it
	// has closed and been collected.
	const cycles = await evaluate(devtools, sessionId, `(async () => {
		const stats = window.__WEBGLRIPPER_TEST__.preview;
		const peaks = [], heaps = [], glLeft = [];
		for (let cycle = 0; cycle < 10; cycle++) {
			const data = await window.makeData(48, 1000 + cycle * 300);
			window.openPreview(data).then(() => {});
			// Let every texture of the cycle be decoded and uploaded, watching the peak meanwhile
			const start = performance.now();
			let last = -1, stableSince = performance.now(), peak = 0;
			while (performance.now() - start < 4000) {
				await new Promise(r => setTimeout(r, 50));
				const view = window.__WEBGLRIPPER_TEST__.previewView;
				const live = view ? view.liveTextures : 0;
				peak = Math.max(peak, live);
				if (live !== last) { last = live; stableSince = performance.now(); }
				else if (performance.now() - stableSince > 400) break;
			}
			peaks.push(peak);
			window.closePreviewByEscape();
			for (let i = 0; i < 60 && window.previewHosts(); i++) await new Promise(r => setTimeout(r, 20));
			await new Promise(r => setTimeout(r, 150));
			if (window.gc) { window.gc(); window.gc(); }
			await new Promise(r => setTimeout(r, 80));
			glLeft.push(stats.glTexturesLeft);
			heaps.push(performance.memory ? performance.memory.usedJSHeapSize : 0);
		}
		window.ticking = false;
		return { peaks, heaps, closes: stats.closes, opens: stats.opens, liveAfter: stats.lastTextures, lastThumbnails: stats.lastThumbnails,
			glLeft: glLeft[glLeft.length - 1], hosts: window.previewHosts() };
	})()`);
	const firstPeak = cycles.peaks[0];
	const spread = Math.max(...cycles.peaks) - Math.min(...cycles.peaks);
	report('ten open/close cycles all closed', cycles.closes >= 11 && cycles.opens >= 11 && cycles.hosts === 0, cycles);
	report('no temporary textures or bitmaps are left after closing', cycles.liveAfter === 0 && cycles.lastThumbnails === 0 && cycles.glLeft === 0, cycles);
	report('the texture peak stays bounded across ten cycles', firstPeak > 0 && Math.max(...cycles.peaks) <= firstPeak * 1.5 + 4, { firstPeak, spikes: spread, peaks: cycles.peaks });
	report('the JS heap does not keep growing across cycles', cycles.heaps.length >= 2 && cycles.heaps[cycles.heaps.length - 1] <= cycles.heaps[0] * 1.6 + 8e6, cycles.heaps);

	report('no page errors during the preview tests', errors.length === 0, errors.slice(0, 8));
}

main();
