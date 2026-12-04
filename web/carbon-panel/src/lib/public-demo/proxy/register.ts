// SPDX-License-Identifier: MPL-2.0
// OSS-516 registration adapter for the read-only demo proxy state.
import { ProxyService } from '../../proto/carbonpanel/v1/proxy_pb';
import type { PublicDemoRuntime } from '../runtime';
import { createDemoProxyService } from './proxy-service';

export function registerPublicDemoProxy(runtime: PublicDemoRuntime): void {
	runtime.registerService(ProxyService, createDemoProxyService());
}
