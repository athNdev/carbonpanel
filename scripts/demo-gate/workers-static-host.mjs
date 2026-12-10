// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Static host for the reviewed synthetic Carbon Panel demo snapshot.
//
// The Worker is worker-first for every request (`run_worker_first: true`) and
// has one binding: the read-only `ASSETS` binding. It makes no outbound
// requests, holds no secrets and has no API, RPC, WebSocket or socket surface.
// It mirrors the host contract in `scripts/demo-gate/static-origin.mjs`:
// GET/HEAD only, reserved backend prefixes refused as JSON 404, a restrictive
// CSP with a hash for SvelteKit's inline bootstrap, nosniff and no CORS. The
// fallback is closed: only a known UI route receives the SPA shell; every
// other extensionless path is a JSON 404 rather than silent HTML.

import {
  ASSET_PATHS,
  FRAME_SCRIPT_HASHES,
  INLINE_SCRIPT_HASHES,
  ROUTE_PATTERNS,
} from './generated.js';

const assetPaths = new Set(ASSET_PATHS.map((path) => new URL(path, 'https://demo.invalid').pathname));

const RESERVED_PREFIXES = Object.freeze([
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

const STATIC_EXTENSIONS = new Set([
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

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
];

const CONTENT_SECURITY_POLICY = [
  CSP_DIRECTIVES[0],
  `script-src ${["'self'", ...[...INLINE_SCRIPT_HASHES, ...FRAME_SCRIPT_HASHES].map((hash) => `'sha256-${hash}'`)].join(' ')}`,
  ...CSP_DIRECTIVES.slice(1),
].join('; ');

const HOST_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=(), interest-cohort=()',
});

/**
 * Decode a request target to the pathname a browser would route on, failing
 * closed on ambiguous encodings. This is the worker-side mirror of
 * `normalizeRequestPath` in `scripts/demo-gate/allowlist.mjs`.
 */
function normalizePath(target) {
  let path = String(target ?? '/');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return null;
    }
  }
  path = path.split('?')[0].split('#')[0];
  let stable = false;
  for (let round = 0; round < 4; round++) {
    const separated = path.replace(/\\/g, '/');
    let next;
    try {
      next = decodeURIComponent(separated);
    } catch {
      return null;
    }
    if (next.includes('\0')) return null;
    if (next === path) {
      stable = true;
      break;
    }
    path = next;
  }
  if (!stable) return null;
  const collapsed = `/${path}`.replace(/^\/+/, '/');
  try {
    return new URL(`http://demo.invalid${collapsed}`).pathname;
  } catch {
    return null;
  }
}

function isReservedPath(pathname) {
  const candidate = pathname.toLowerCase();
  return RESERVED_PREFIXES.some((prefix) => {
    if (prefix.endsWith('.')) return candidate.startsWith(prefix);
    return candidate === prefix || candidate.startsWith(`${prefix}/`) || candidate.startsWith(`${prefix}.`);
  });
}

function isStaticPath(pathname) {
  const dot = pathname.lastIndexOf('.');
  if (dot < 0) return false;
  return STATIC_EXTENSIONS.has(pathname.slice(dot).toLowerCase());
}

function routeSegments(route) {
  return route === '/' ? [] : route.split('/').filter(Boolean);
}

function matchesUiRoute(pathname) {
  const candidate = pathname === '/' ? [] : pathname.split('/').filter(Boolean);
  return ROUTE_PATTERNS.some((route) => {
    const pattern = routeSegments(route);
    if (pattern.length !== candidate.length) return false;
    return pattern.every((segment, index) => (
      segment.startsWith(':') ? candidate[index].length > 0 : segment === candidate[index]
    ));
  });
}

function jsonResponse(method, status, payload, extraHeaders = {}) {
  const text = JSON.stringify(payload);
  const headers = new Headers({ ...HOST_HEADERS, ...extraHeaders });
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Content-Length', String(new TextEncoder().encode(text).byteLength));
  return new Response(method === 'HEAD' ? null : text, { status, headers });
}

function addHostHeaders(headers) {
  for (const [name, value] of Object.entries(HOST_HEADERS)) headers.set(name, value);
  headers.delete('Access-Control-Allow-Origin');
  headers.delete('Access-Control-Allow-Credentials');
  headers.delete('Set-Cookie');
  return headers;
}

function withHostHeaders(response, method) {
  const headers = addHostHeaders(new Headers(response.headers));
  return new Response(method === 'HEAD' ? null : response.body, {
    status: response.status,
    headers,
  });
}

async function fetchAsset(env, request, pathname, method) {
  const url = new URL(request.url);
  url.pathname = pathname;
  url.search = '';
  url.hash = '';
  // Only the normalized path crosses into the asset binding: request
  // credentials, conditionals and cookies never reach the asset server. Assets
  // are fetched with GET because the asset binding does not expose a reliable
  // Content-Length on HEAD; a HEAD reads the body only to report that length
  // and then returns no body.
  const assetRequest = new Request(url.toString(), { method: 'GET' });
  const response = await env.ASSETS.fetch(assetRequest);
  if (method === 'HEAD') {
    const bytes = await response.arrayBuffer();
    const headers = addHostHeaders(new Headers(response.headers));
    headers.set('Content-Length', String(bytes.byteLength));
    return new Response(null, { status: response.status, headers });
  }
  return withHostHeaders(response, method);
}

async function fetchIndex(env, request, method) {
  const response = await fetchAsset(env, request, '/index.html', method);
  if (response.status !== 200) {
    return jsonResponse(method, 500, { error: 'artifact_has_no_index_html' });
  }
  return response;
}

export default {
  async fetch(request, env) {
    const method = (request.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return jsonResponse(method, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
    }

    let pathname = normalizePath(new URL(request.url).pathname);
    if (pathname === null) {
      return jsonResponse(method, 400, { error: 'bad_request' });
    }
    if (isReservedPath(pathname)) {
      return jsonResponse(method, 404, { error: 'reserved_path' });
    }

    // Trailing slashes are not part of a known UI route; the SPA route table
    // is matched without them. Static file lookup uses the exact path.
    const routePath = pathname !== '/' && pathname.endsWith('/')
      ? pathname.replace(/\/+$/, '')
      : pathname;

    if (assetPaths.has(pathname)) {
      const served = await fetchAsset(env, request, pathname, method);
      if (served.status === 404) {
        return jsonResponse(method, 404, { error: 'not_found' });
      }
      return served;
    }
    if (isStaticPath(pathname)) {
      return jsonResponse(method, 404, { error: 'not_found' });
    }

    if (matchesUiRoute(routePath)) {
      return fetchIndex(env, request, method);
    }

    // Closed fallback: unknown extensionless paths never receive the shell.
    return jsonResponse(method, 404, { error: 'not_found' });
  },
};
