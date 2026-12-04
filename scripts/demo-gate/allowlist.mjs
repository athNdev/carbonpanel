// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The public demo is an app-only, same-origin static site. Every browser
// request is either a document navigation, a declared static asset, or a
// violation. There is no backend, RPC, socket, credential or third-party
// network surface. This module is the single allowlist both the disposable
// static origin and the browser capture use; a request the origin serves is
// still a gate failure if the capture classifies it as a violation.

// Reserved prefixes belong to a real Panel or to any future synthetic
// service. They are refused by the static origin and classified as backend
// attempts even when a host might otherwise answer them. Tests assert that
// unknown paths under these prefixes never fall back to the SPA shell.
export const RESERVED_PREFIXES = Object.freeze([
  '/api',
  '/ws',
  '/rpc',
  '/connect',
  '/grpc',
  '/healthz',
  '/readyz',
  '/metrics',
  '/openapi',
  '/carbonpanel.',
  '/api.v1.',
]);

// Only declared content types are static. A fetch to an extensionless path is
// not "some JSON the app might want": it is either a navigation (handled
// separately) or an attempted endpoint.
export const STATIC_EXTENSIONS = Object.freeze([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.map',
  '.json',
  '.webmanifest',
  '.txt',
  '.xml',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.wasm',
  '.prbm',
  '.bin',
  '.zip',
  '.gz',
  '.br',
]);

const STATIC_SUFFIXES = new Set(STATIC_EXTENSIONS);

function normaliseHeaders(headers) {
  const result = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (value === undefined || value === null) continue;
    result[String(key).toLowerCase()] = Array.isArray(value)
      ? value.join(', ')
      : String(value);
  }
  return result;
}

export function isReservedPath(pathname) {
  return RESERVED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('.') ? prefix : `${prefix}/`),
  );
}

export function isStaticPath(pathname) {
  const dot = pathname.lastIndexOf('.');
  if (dot < 0) return false;
  return STATIC_SUFFIXES.has(pathname.slice(dot).toLowerCase());
}

function violation(kind, detail, request) {
  return { allowed: false, kind, detail, request };
}

/**
 * Classify one captured request against the demo origin.
 *
 * `request` is the subset of a Playwright request the gate records:
 * `{ url, method, resourceType, isNavigation, serviceWorker, headers }`.
 */
export function classifyRequest(request, origin) {
  const { url, method = 'GET', resourceType = 'other', isNavigation = false } = request;
  const headers = normaliseHeaders(request.headers);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return violation('malformed', 'unparseable URL', request);
  }

  // Locally constructed assets are not network destinations. `data:` and
  // `blob:` stay in the document; `about:blank` is an empty frame.
  if (parsed.protocol === 'data:' || parsed.protocol === 'blob:' || parsed.href === 'about:blank') {
    return { allowed: true, kind: 'inline', request };
  }
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    return violation('websocket', 'native WebSocket attempt', request);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return violation('external', `unsupported protocol ${parsed.protocol}`, request);
  }
  if (parsed.origin !== origin) {
    return violation('external', `origin ${parsed.origin} is not the demo origin`, request);
  }
  if (parsed.username || parsed.password) {
    return violation('credentials', 'URL carries userinfo credentials', request);
  }

  for (const header of ['authorization', 'proxy-authorization', 'cookie']) {
    if (headers[header]) {
      return violation('credentials', `request carries ${header}`, request);
    }
  }

  const upper = String(method).toUpperCase();
  if (upper !== 'GET' && upper !== 'HEAD') {
    return violation('mutation', `${upper} is not a static read`, request);
  }
  let pathname = parsed.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    return violation('malformed', 'path is not valid percent-encoding', request);
  }
  if (isReservedPath(pathname)) {
    return violation('reserved', `path ${pathname} is a reserved backend prefix`, request);
  }
  if (isNavigation || resourceType === 'document') {
    return { allowed: true, kind: 'document', request };
  }
  if (isStaticPath(pathname)) {
    return { allowed: true, kind: 'static', request };
  }
  return violation(
    'unknown',
    `${resourceType} request to extensionless path ${pathname}`,
    request,
  );
}

/**
 * Classify a recorded set of requests plus native socket attempts.
 *
 * Returns every violation, a per-kind count and the evaluated requests so the
 * report can show what the browser actually asked for. WebSocket attempts are
 * violations even when the socket never opened.
 */
export function classifyRequests(requests, origin, websockets = []) {
  const evaluated = requests.map((request) => classifyRequest(request, origin));
  const socketViolations = websockets.map((socket) => ({
    allowed: false,
    kind: 'websocket',
    detail: 'native WebSocket attempt',
    request: { url: socket.url, method: 'GET', resourceType: 'websocket', isNavigation: false },
  }));
  const all = [...evaluated, ...socketViolations];
  const violations = all.filter((item) => !item.allowed);
  const counts = {};
  for (const item of all) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  return { allowed: violations.length === 0, violations, counts, evaluated };
}
