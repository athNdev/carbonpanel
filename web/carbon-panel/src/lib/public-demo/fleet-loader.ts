// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Optional seam for OSS-516/519/520 fleet, settings and content adapters. The
// glob is empty on the foundation branch, so this module never binds to a file
// that does not exist yet. A module dropped under ./fleet may register itself by
// exporting `registerPublicDemoFleet(runtime)`.
import { getPublicDemoRuntime, type PublicDemoRuntime } from './runtime';

export type PublicDemoFleetRegistrar = (runtime: PublicDemoRuntime) => void;

export function loadOptionalFleetAdapters(): string[] {
	const runtime = getPublicDemoRuntime();
	const modules = import.meta.glob('./fleet/**/*.ts', { eager: true }) as Record<
		string,
		Record<string, unknown>
	>;
	const loaded: string[] = [];
	for (const [path, module] of Object.entries(modules)) {
		if (/\.(?:test|spec)\.ts$/.test(path)) continue;
		const register = module.registerPublicDemoFleet as PublicDemoFleetRegistrar | undefined;
		if (typeof register !== 'function') continue;
		register(runtime);
		loaded.push(path);
	}
	return loaded;
}
