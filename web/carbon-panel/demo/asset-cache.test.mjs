// SPDX-License-Identifier: MPL-2.0
import { describe, expect, test } from 'bun:test';
import { assetCacheKey, withAssetCacheKey } from './asset-cache.mjs';

const page =
	'<link rel="stylesheet" href="./assets/styles.css" />' +
	'<script src="./assets/script.js"></script>';

function keyed(css, script) {
	return withAssetCacheKey(
		withAssetCacheKey(page, './assets/styles.css', css),
		'./assets/script.js',
		script
	);
}

describe('homepage asset cache keys', () => {
	test('identical bytes produce the same stable key', () => {
		expect(assetCacheKey('body{}')).toBe(assetCacheKey('body{}'));
		expect(keyed('css', 'js')).toBe(keyed('css', 'js'));
	});

	test('a content change alters only the affected asset reference', () => {
		const original = keyed('css', 'js');
		const changed = keyed('css changed', 'js');
		expect(changed).not.toBe(original);
		expect(changed).toContain(`./assets/script.js?v=${assetCacheKey('js')}"`);
		expect(changed).not.toContain(`./assets/styles.css?v=${assetCacheKey('css')}"`);
	});

	test('manual or ambiguous references fail closed', () => {
		expect(() =>
			withAssetCacheKey(
				'<link rel="stylesheet" href="./assets/styles.css?v=20261113f" />',
				'./assets/styles.css',
				'css'
			)
		).toThrow('Expected one "./assets/styles.css" reference, found 0');
		expect(() => withAssetCacheKey(page + page, './assets/styles.css', 'css')).toThrow(
			'Expected one "./assets/styles.css" reference, found 2'
		);
	});
});
