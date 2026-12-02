<!--
SPDX-License-Identifier: MPL-2.0
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
	import { CarbonButton, CarbonSpinner } from '$lib/components/carbon';
	import ServerTabPanel from '$lib/components/server-ui/ServerTabPanel.svelte';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Download, Trash2, Loader2, Package, RefreshCw, Upload } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import type { Server } from '$lib/proto/carbonpanel/v1/common_pb';
	import { rpcClient, wasRpcErrorToasted } from '$lib/api/rpc-client';
	import { uploadFile } from '$lib/utils/chunked-upload';
	import DatapackBrowserDialog from '$lib/components/datapack-browser-dialog.svelte';

	interface Props {
		server: Server;
	}

	let { server }: Props = $props();

	let datapacks = $state<
		Array<{
			fileName: string;
			displayName: string;
			size: number;
			packFormat: string;
			formatWarning: string;
		}>
	>([]);
	let loading = $state(false);
	let error = $state('');
	let browseOpen = $state(false);
	let deleting = $state<Record<string, boolean>>({});
	let fileInput = $state<HTMLInputElement | null>(null);
	let uploading = $state(false);
	let uploadPercent = $state(0);

	async function handleUpload(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		input.value = ''; // allow re-selecting the same file
		if (!file) return;

		if (!file.name.toLowerCase().endsWith('.zip')) {
			toast.error('Datapacks must be .zip archives containing pack.mcmeta');
			return;
		}

		uploading = true;
		uploadPercent = 0;
		try {
			const { sessionId } = await uploadFile(file, {
				onProgress: (p) => (uploadPercent = Math.round(p.percentComplete))
			});
			await rpcClient.datapack.uploadDatapack({
				serverId: server.id,
				uploadSessionId: sessionId,
				fileName: file.name
			});
			toast.success(`Uploaded datapack ${file.name}`);
			await load();
		} catch (e) {
			if (!wasRpcErrorToasted(e)) {
				toast.error(e instanceof Error ? e.message : 'Upload failed');
			}
		} finally {
			uploading = false;
		}
	}

	async function load() {
		loading = true;
		error = '';
		try {
			const res = await rpcClient.datapack.listDatapacks({ serverId: server.id });
			datapacks = (res.datapacks ?? []).map((d) => ({
				fileName: d.fileName,
				displayName: d.displayName,
				size: Number(d.size),
				packFormat: d.packFormat ?? '',
				formatWarning: d.formatWarning ?? ''
			}));
		} catch (e) {
			error = e instanceof Error ? e.message : 'Failed to load datapacks';
		} finally {
			loading = false;
		}
	}

	async function remove(fileName: string) {
		deleting = { ...deleting, [fileName]: true };
		try {
			await rpcClient.datapack.deleteDatapack({ serverId: server.id, fileName });
			toast.success(`Removed ${fileName}`);
			await load();
		} catch (e) {
			if (!wasRpcErrorToasted(e)) {
				toast.error(e instanceof Error ? e.message : 'Delete failed');
			}
		} finally {
			deleting = { ...deleting, [fileName]: false };
		}
	}

	$effect(() => {
		if (server.id) {
			load();
		}
	});
</script>

<ServerTabPanel
	title="Datapacks"
	description="Datapacks in the world's datapacks/ folder. They run on vanilla servers without a mod loader."
>
	{#snippet actions()}
		<input
			bind:this={fileInput}
			type="file"
			accept=".zip,application/zip"
			class="hidden"
			onchange={handleUpload}
		/>
		<CarbonButton kind="ghost" size="sm" iconOnly onclick={load} aria-label="Refresh datapacks">
			<RefreshCw class="h-4 w-4" />
		</CarbonButton>
		<CarbonButton
			kind="secondary"
			size="sm"
			disabled={uploading}
			onclick={() => fileInput?.click()}
		>
			{#if uploading}<Loader2 class="h-4 w-4 animate-spin" /> Uploading… {uploadPercent}%{:else}<Upload
					class="h-4 w-4"
				/> Upload Datapack{/if}
		</CarbonButton>
		<CarbonButton kind="primary" size="sm" onclick={() => (browseOpen = true)}>
			<Download class="h-4 w-4" /> Browse Datapacks
		</CarbonButton>
	{/snippet}
	<div class="min-h-0 flex-1 overflow-auto p-4">
		{#if error}
			<p class="border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive-text">
				{error}
			</p>
		{/if}

		{#if loading}
			<div class="flex items-center justify-center py-8">
				<CarbonSpinner size="md" label="Loading" description="Loading datapacks…" />
			</div>
		{:else if datapacks.length === 0}
			<Card class="border-border bg-card">
				<CardContent class="flex flex-col items-center gap-2 py-10 text-center">
					<Package class="h-8 w-8 text-muted-foreground" />
					<p class="text-sm text-muted-foreground">No datapacks installed</p>
					<CarbonButton
						onclick={() => (browseOpen = true)}
						class="rounded-none bg-primary text-white"
					>
						Browse Datapacks
					</CarbonButton>
				</CardContent>
			</Card>
		{:else}
			<div class="space-y-2">
				{#each datapacks as d (d.fileName)}
					<Card class="border-border bg-card">
						<CardContent class="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
							<div class="flex min-w-0 flex-1 items-start gap-3">
								<Package class="mt-0.5 h-5 w-5 shrink-0 text-primary" />
								<div class="min-w-0 flex-1 space-y-0.5">
									<p class="font-medium break-words text-foreground" title={d.displayName}>
										{d.displayName}
									</p>
									<p class="text-xs break-words text-muted-foreground" title={d.fileName}>
										{d.fileName}
									</p>
									{#if d.packFormat}
										<p class="text-xs break-words text-muted-foreground">
											pack format {d.packFormat}
										</p>
									{/if}
									{#if d.formatWarning}
										<p class="text-xs break-words text-destructive-text">{d.formatWarning}</p>
									{/if}
								</div>
							</div>
							<div
								class="flex w-full shrink-0 items-center justify-between gap-3 pl-8 sm:w-auto sm:justify-end sm:pl-0"
							>
								<Badge class="border-border bg-muted whitespace-nowrap text-foreground">
									{(d.size / 1024).toFixed(1)} KB
								</Badge>
								<CarbonButton
									kind="ghost"
									onclick={() => remove(d.fileName)}
									disabled={deleting[d.fileName]}
									class="shrink-0 rounded-none text-destructive-text hover:bg-destructive/20"
									aria-label={`Delete ${d.displayName}`}
								>
									{#if deleting[d.fileName]}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Trash2
											class="h-4 w-4"
										/>{/if}
								</CarbonButton>
							</div>
						</CardContent>
					</Card>
				{/each}
			</div>
		{/if}
	</div>
</ServerTabPanel>

<DatapackBrowserDialog
	bind:open={browseOpen}
	gameVersion={server.mcVersion ?? ''}
	install={async (datapackId, gameVersion, indexer) => {
		await rpcClient.datapack.installDatapack({
			serverId: server.id,
			datapackId,
			gameVersion,
			indexer
		});
	}}
	onInstalled={load}
/>
