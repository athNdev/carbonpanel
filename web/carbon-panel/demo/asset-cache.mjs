// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto';

/** A short, deterministic cache key derived from an asset's built bytes. */
export function assetCacheKey(bytes) {
	return createHash('sha256').update(bytes).digest('hex').slice(0, 12);
}

/**
 * Point one exact local asset reference at its built bytes. Fail closed when the
 * page reference is missing, duplicated, or still carries a manual query.
 */
export function withAssetCacheKey(html, assetPath, bytes) {
	const reference = `"${assetPath}"`;
	const occurrences = html.split(reference).length - 1;
	if (occurrences !== 1) {
		throw new Error(`Expected one ${reference} reference, found ${occurrences}`);
	}
	return html.replace(reference, `"${assetPath}?v=${assetCacheKey(bytes)}"`);
}
