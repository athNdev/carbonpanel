// SPDX-License-Identifier: MPL-2.0

import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { create as createMsg } from '@bufbuild/protobuf';
import {
	CapabilitySchema,
	ListCapabilitiesResponseSchema,
	ListMapOverlaysResponseSchema,
	ListWorldViewTargetsResponseSchema,
	GetWorldViewSessionResponseSchema,
	GetWorldViewStatusResponseSchema,
	MapOverlaySchema,
	RendererDescriptorSchema,
	RendererState,
	RendererType,
	WorldRef_Kind,
	WorldRefSchema,
	WorldViewTargetSchema,
	type Capability,
	type MapOverlay,
	type WorldViewTarget
} from '$lib/proto/carbonpanel/v1/worldview_pb';

const t = (iso: string) => timestampFromDate(new Date(iso));

export const DEMO_MAP_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" role="img" aria-label="Synthetic demo map preview">
  <rect width="320" height="200" fill="#eef4ea"/>
  <path d="M0 145 L45 120 L90 132 L130 108 L175 122 L220 98 L270 115 L320 92 L320 200 L0 200 Z" fill="#86a873"/>
  <path d="M0 158 L55 140 L105 148 L150 132 L205 144 L255 128 L320 138 L320 200 L0 200 Z" fill="#6f915d"/>
  <path d="M72 150 C95 136, 115 136, 140 150 C160 162, 185 162, 210 150" fill="none" stroke="#5d86b3" stroke-width="6" stroke-linecap="round"/>
  <circle cx="156" cy="108" r="8" fill="#f4b942" stroke="#7a5a12" stroke-width="2"/>
  <text x="16" y="24" font-family="monospace" font-size="12" fill="#35524a">Demo World Map (synthetic)</text>
</svg>`;

export const DEMO_MAP_IMAGE_DATA_URL = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(DEMO_MAP_IMAGE_SVG)}`;

const atlasRef = create(WorldRefSchema, {
	kind: WorldRef_Kind.SERVER_LOCAL,
	serverId: 'srv-demo-survival',
	levelName: 'world'
});

const creativeRef = create(WorldRefSchema, {
	kind: WorldRef_Kind.LIBRARY_BINDING,
	serverId: 'srv-demo-creative',
	levelName: 'world',
	bindingId: 'bind-demo-creative'
});

export const DEMO_WORLDVIEW_TARGETS: WorldViewTarget[] = [
	create(WorldViewTargetSchema, {
		serverId: 'srv-demo-survival',
		worldRef: atlasRef,
		name: 'Atlas Plains',
		dimension: 'minecraft:overworld',
		rendererType: RendererType.NATIVE,
		rendererState: RendererState.NATIVE_AVAILABLE,
		lastRender: t('2026-04-02T09:35:00Z'),
		renderer: create(RendererDescriptorSchema, {
			type: RendererType.NATIVE,
			version: 'demo',
			capabilities: ['map.2d', 'markers', 'dimensions'],
			webBasePath: '/demo/maps/atlas/'
		}),
		nodeId: 'node-demo-local',
		error: ''
	}),
	create(WorldViewTargetSchema, {
		serverId: 'srv-demo-creative',
		worldRef: creativeRef,
		name: 'Creative Showcase',
		dimension: 'minecraft:overworld',
		rendererType: RendererType.STATIC,
		rendererState: RendererState.READY,
		lastRender: t('2026-03-28T14:05:00Z'),
		renderer: create(RendererDescriptorSchema, {
			type: RendererType.STATIC,
			version: 'demo',
			capabilities: ['map.2d', 'static'],
			webBasePath: '/demo/maps/creative/'
		}),
		nodeId: 'node-demo-local',
		error: ''
	})
];

export function demoCapabilitiesFor(type: RendererType): Capability[] {
	if (type === RendererType.NATIVE) {
		return [
			create(CapabilitySchema, { name: 'map.2d', supported: true, detail: 'Synthetic terrain preview' }),
			create(CapabilitySchema, { name: 'map.3d', supported: false, detail: 'Not available in demo' }),
			create(CapabilitySchema, { name: 'dimensions', supported: true, detail: 'Overworld only' }),
			create(CapabilitySchema, { name: 'markers', supported: true, detail: 'Panel-owned overlays' }),
			create(CapabilitySchema, { name: 'players', supported: false, detail: 'No live players in demo' })
		];
	}
	return [
		create(CapabilitySchema, { name: 'map.2d', supported: true, detail: 'Static sample image' }),
		create(CapabilitySchema, { name: 'static', supported: true, detail: 'Bundled sample' }),
		create(CapabilitySchema, { name: 'markers', supported: false, detail: 'Read-only sample' })
	];
}

export const DEMO_MAP_OVERLAYS: MapOverlay[] = [
	create(MapOverlaySchema, {
		id: 'ov-demo-spawn',
		serverId: 'srv-demo-survival',
		worldRef: atlasRef,
		dimension: 'minecraft:overworld',
		kind: 'poi',
		x: 128,
		z: -64,
		label: 'Spawn Plaza',
		style: 'amber',
		owner: 'demo-operator',
		sensitive: false,
		updatedAt: t('2026-04-02T09:35:00Z')
	}),
	create(MapOverlaySchema, {
		id: 'ov-demo-base',
		serverId: 'srv-demo-survival',
		worldRef: atlasRef,
		dimension: 'minecraft:overworld',
		kind: 'waypoint',
		x: -220,
		z: 340,
		label: 'Coastal Base',
		style: 'blue',
		owner: 'demo-operator',
		sensitive: false,
		updatedAt: t('2026-04-02T09:35:00Z')
	})
];

export function demoWorldViewTargetKey(serverId: string, levelName = 'world', dimension = 'minecraft:overworld'): string {
	return `${serverId}:${levelName}:${dimension}`;
}
