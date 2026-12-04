// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Deny-by-default non-RPC seams for the public demo. RPC itself is already
// local (see transport.ts); this module makes sure REST, fetch, XHR, beacons,
// EventSource, native WebSocket/WebTransport, navigation and resource elements
// cannot fall through to a real origin. Only the demo build imports it.
import type { PublicDemoRuntime } from './runtime';

const RESERVED_PREFIXES = [
	'/api',
	'/carbonpanel.v1',
	'/grpc.reflection',
	'/connect',
	'/ws',
	'/healthz',
	'/metrics'
];

const STATIC_ROOTS = ['/_app/', '/assets/', '/fonts/', '/icons/', '/images/', '/static/'];
const STATIC_EXTENSION =
	/\.(?:js|mjs|css|map|json|wasm|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|avif|ico|txt|xml)$/i;

function demoJson(status: number, kind: string, message: string): Response {
	return new Response(
		JSON.stringify({
			error: {
				code: 'public_demo_unavailable',
				kind,
				message
			}
		}),
		{
			status,
			headers: {
				'content-type': 'application/json; charset=utf-8',
				'x-carbon-public-demo': 'local'
			}
		}
	);
}

function demoBaseUrl(): string {
	const href = typeof window !== 'undefined' ? window.location.href : '';
	return /^https?:\/\//i.test(href) ? href : 'http://localhost/';
}

function demoOrigin(): string {
	return new URL(demoBaseUrl()).origin;
}

function parseUrl(input: RequestInfo | URL): URL | null {
	try {
		const raw = input instanceof Request ? input.url : String(input);
		return new URL(raw, demoBaseUrl());
	} catch {
		return null;
	}
}

function reservedPrefix(pathname: string): string | null {
	return (
		RESERVED_PREFIXES.find(
			(prefix) =>
				pathname === prefix ||
				pathname.startsWith(`${prefix}/`) ||
				pathname.startsWith(`${prefix}.`)
		) ?? null
	);
}

function isStaticAssetPath(pathname: string): boolean {
	return STATIC_ROOTS.some((root) => pathname.startsWith(root)) || STATIC_EXTENSION.test(pathname);
}

function isLocalScheme(url: URL): boolean {
	return url.protocol === 'data:' || url.protocol === 'blob:';
}

export interface PublicDemoRequestDecision {
	allowed: boolean;
	kind: 'rest' | 'rpc' | 'socket' | 'external' | 'xhr' | 'navigation' | 'resource';
	reason: string;
}

export function classifyPublicDemoRequest(url: URL, method = 'GET'): PublicDemoRequestDecision {
	if (isLocalScheme(url)) return { allowed: true, kind: 'resource', reason: 'local scheme' };
	if (url.origin === demoOrigin()) {
		const reserved = reservedPrefix(url.pathname);
		if (reserved) {
			if (reserved === '/ws') {
				return { allowed: false, kind: 'socket', reason: 'native WebSocket is disabled' };
			}
			if (reserved === '/api') {
				return { allowed: false, kind: 'rest', reason: 'unregistered REST path' };
			}
			return { allowed: false, kind: 'rpc', reason: 'RPC path is local-only' };
		}
		if ((method === 'GET' || method === 'HEAD') && isStaticAssetPath(url.pathname)) {
			return { allowed: true, kind: 'resource', reason: 'static asset' };
		}
		return {
			allowed: false,
			kind: 'external',
			reason: 'only same-origin static assets may load'
		};
	}
	return { allowed: false, kind: 'external', reason: 'cross-origin request' };
}

type GuardWindow = Window &
	typeof globalThis & {
		__carbonPublicDemoGuard?: boolean;
	};

/** Install once per tab. Returns false when already installed. */
export function installPublicDemoNetworkGuard(runtime: PublicDemoRuntime): boolean {
	const guardedWindow = window as GuardWindow;
	if (guardedWindow.__carbonPublicDemoGuard) return false;
	guardedWindow.__carbonPublicDemoGuard = true;
	runtime.markGuardInstalled();

	const originalFetch = globalThis.fetch.bind(globalThis);

	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = parseUrl(input);
		const method = (
			init?.method ?? (input instanceof Request ? input.method : 'GET')
		).toUpperCase();
		if (!url) {
			runtime.recordDenied('external', method, String(input), 'invalid URL');
			return demoJson(400, 'external', 'The public demo only accepts local requests.');
		}
		if (isLocalScheme(url)) return originalFetch(input as RequestInfo, init);

		const reserved = url.origin === demoOrigin() ? reservedPrefix(url.pathname) : null;
		if (reserved === '/api') {
			const request =
				input instanceof Request ? input : new Request(url.toString(), { ...(init ?? {}), method });
			const handled = await runtime.dispatchRest(method, url.pathname, request);
			if (handled) return handled;
			runtime.recordDenied('rest', method, url.toString(), 'no demo REST handler');
			return demoJson(501, 'rest', 'This API is not available in the public demo.');
		}

		const decision = classifyPublicDemoRequest(url, method);
		if (!decision.allowed) {
			runtime.recordDenied(decision.kind, method, url.toString(), decision.reason);
			const status = decision.kind === 'external' ? 403 : 501;
			return demoJson(status, decision.kind, decision.reason);
		}
		return originalFetch(input as RequestInfo, init);
	};

	// XMLHttpRequest is not used by the local Connect transport. Replacing it
	// with a local responder means a direct caller cannot reach a real origin.
	class DemoUnavailableXHR {
		readyState = 0;
		status = 0;
		statusText = '';
		responseText = '';
		response: unknown = '';
		responseType: XMLHttpRequestResponseType = '';
		responseURL = '';
		timeout = 0;
		withCredentials = false;
		upload = new EventTarget();
		onreadystatechange: ((event: Event) => void) | null = null;
		onload: ((event: Event) => void) | null = null;
		onerror: ((event: Event) => void) | null = null;
		onabort: ((event: Event) => void) | null = null;
		ontimeout: ((event: Event) => void) | null = null;
		onloadend: ((event: Event) => void) | null = null;
		private method = 'GET';
		private target = '';
		private readonly listeners = new Map<string, Set<EventListener>>();

		addEventListener(type: string, listener: EventListener): void {
			let set = this.listeners.get(type);
			if (!set) {
				set = new Set();
				this.listeners.set(type, set);
			}
			set.add(listener);
		}

		removeEventListener(type: string, listener: EventListener): void {
			this.listeners.get(type)?.delete(listener);
		}

		private emit(type: string, event: Event): void {
			const handler =
				this[
					`on${type}` as
						'onreadystatechange' | 'onload' | 'onerror' | 'onabort' | 'ontimeout' | 'onloadend'
				];
			handler?.call(this as unknown as XMLHttpRequest, event);
			for (const listener of this.listeners.get(type) ?? []) {
				listener.call(this as unknown as XMLHttpRequest, event);
			}
		}

		open(method: string, url: string | URL): void {
			this.method = method.toUpperCase();
			this.target = String(url);
			this.readyState = 1;
			this.emit('readystatechange', new Event('readystatechange'));
		}

		setRequestHeader(): void {
			// No network request is made.
		}

		send(): void {
			const url = (() => {
				try {
					return new URL(this.target, demoBaseUrl()).toString();
				} catch {
					return this.target;
				}
			})();
			runtime.recordDenied('xhr', this.method, url, 'XMLHttpRequest is disabled');
			this.readyState = 4;
			this.status = 501;
			this.statusText = 'Not Implemented';
			this.responseText = JSON.stringify({
				error: {
					code: 'public_demo_unavailable',
					kind: 'xhr',
					message: 'XMLHttpRequest is not available in the public demo.'
				}
			});
			this.response = this.responseText;
			this.responseURL = url;
			queueMicrotask(() => {
				this.emit('readystatechange', new Event('readystatechange'));
				this.emit('load', new ProgressEvent('load'));
				this.emit('loadend', new ProgressEvent('loadend'));
			});
		}

		abort(): void {
			this.readyState = 0;
			this.status = 0;
			this.emit('abort', new ProgressEvent('abort'));
		}

		getAllResponseHeaders(): string {
			return 'content-type: application/json; charset=utf-8\r\nx-carbon-public-demo: local\r\n';
		}

		getResponseHeader(name: string): string | null {
			return name.toLowerCase() === 'content-type'
				? 'application/json; charset=utf-8'
				: name.toLowerCase() === 'x-carbon-public-demo'
					? 'local'
					: null;
		}

		overrideMimeType(): void {
			// No network request is made.
		}
	}
	window.XMLHttpRequest = DemoUnavailableXHR as unknown as typeof XMLHttpRequest;

	// Any direct native socket construction fails closed. The real console uses
	// the build-selected WebSocketDependencies factory instead.
	class DemoNativeSocketBlocked {
		constructor() {
			throw new Error('Native WebSocket is disabled in the public demo.');
		}
	}

	window.WebSocket = DemoNativeSocketBlocked as unknown as typeof WebSocket;
	if ('EventSource' in window) {
		window.EventSource = DemoNativeSocketBlocked as unknown as typeof EventSource;
	}
	if ('WebTransport' in window) {
		(window as unknown as Record<string, unknown>).WebTransport = DemoNativeSocketBlocked;
	}
	if (navigator.sendBeacon) {
		navigator.sendBeacon = () => false;
	}
	if (navigator.serviceWorker?.register) {
		navigator.serviceWorker.register = () =>
			Promise.reject(new Error('Service workers are not used by the public demo.'));
	}

	const originalOpen = window.open.bind(window);
	window.open = (url?: string | URL, target?: string, features?: string): Window | null => {
		if (!url) return null;
		const parsed = parseUrl(url);
		if (!parsed) {
			runtime.recordDenied('navigation', 'OPEN', String(url), 'invalid URL');
			return null;
		}
		const decision = classifyPublicDemoRequest(parsed, 'GET');
		if (!decision.allowed) {
			runtime.recordDenied('navigation', 'OPEN', parsed.toString(), decision.reason);
			return null;
		}
		return originalOpen(url, target, features);
	};

	document.addEventListener(
		'click',
		(event) => {
			const anchor = (event.target as Element | null)?.closest?.('a[href]');
			if (!anchor) return;
			const href = anchor.getAttribute('href');
			if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) {
				return;
			}
			const parsed = parseUrl(href);
			if (!parsed) return;
			const decision = classifyPublicDemoRequest(parsed, 'GET');
			if (!decision.allowed) {
				event.preventDefault();
				event.stopImmediatePropagation();
				runtime.recordDenied('navigation', 'GET', parsed.toString(), decision.reason);
			}
		},
		true
	);

	document.addEventListener(
		'submit',
		(event) => {
			const form = event.target as HTMLFormElement | null;
			const action = form?.getAttribute('action');
			if (!action) return;
			const parsed = parseUrl(action);
			if (!parsed) return;
			const decision = classifyPublicDemoRequest(parsed, 'POST');
			if (!decision.allowed) {
				event.preventDefault();
				event.stopImmediatePropagation();
				runtime.recordDenied('navigation', 'POST', parsed.toString(), decision.reason);
			}
		},
		true
	);

	// Host-level CSP is the authoritative resource boundary. This observer also
	// removes an explicitly external/reserved src before a later mutation can
	// reuse it, and records the attempt for the browser gate.
	const scanResource = (element: Element): void => {
		const tag = element.tagName.toLowerCase();
		if (
			!['iframe', 'img', 'script', 'link', 'source', 'video', 'audio', 'object', 'embed'].includes(
				tag
			)
		) {
			return;
		}
		for (const attribute of ['src', 'href', 'data']) {
			const value = element.getAttribute(attribute);
			if (!value) continue;
			const parsed = parseUrl(value);
			if (!parsed) continue;
			const decision = classifyPublicDemoRequest(parsed, 'GET');
			if (decision.allowed) continue;
			element.removeAttribute(attribute);
			element.setAttribute('data-carbon-demo-blocked', attribute);
			runtime.recordDenied('resource', 'GET', parsed.toString(), decision.reason);
		}
	};

	const observer = new MutationObserver((mutations) => {
		for (const mutation of mutations) {
			if (mutation.type === 'attributes' && mutation.target instanceof Element) {
				scanResource(mutation.target);
			}
			for (const node of mutation.addedNodes) {
				if (!(node instanceof Element)) continue;
				scanResource(node);
				for (const child of node.querySelectorAll('*')) scanResource(child);
			}
		}
	});
	observer.observe(document.documentElement, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ['src', 'href', 'data']
	});
	runtime.registerTeardown(() => observer.disconnect());

	return true;
}
