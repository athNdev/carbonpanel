<!--
SPDX-License-Identifier: MIT AND MPL-2.0
This file includes DiscoPanel material under the MIT License,
Copyright (c) 2025 Nicholas W. Heyer. The MIT license text is in LICENSE
and still applies to that inherited material.
Maintainer changes are licensed under the Mozilla Public License, v. 2.0.
If a copy of the MPL was not distributed with this file, You can obtain
one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
	import { onMount } from 'svelte';
	import { CarbonButton, CarbonConfirm, CarbonTextInput } from '$lib/components/carbon';
	import { canCreateRoles, canUpdateRoles, canDeleteRoles } from '$lib/stores/auth';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Label } from '$lib/components/ui/label';
	import { Badge } from '$lib/components/ui/badge';
	import { Switch } from '$lib/components/ui/switch';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import {
		Table,
		TableBody,
		TableCell,
		TableHead,
		TableHeader,
		TableRow
	} from '$lib/components/ui/table';
	import {
		Dialog,
		DialogContent,
		DialogDescription,
		DialogFooter,
		DialogHeader,
		DialogTitle
	} from '$lib/components/ui/dialog';

	import { toast } from 'svelte-sonner';
	import {
		Plus,
		Trash2,
		Edit,
		Loader2,
		Check,
		X,
		ShieldAlert,
		KeyRound,
		Shield,
		Target,
		Save
	} from '@lucide/svelte';
	import { create } from '@bufbuild/protobuf';
	import { rpcClient } from '$lib/api/rpc-client';
	import type { Role, Permission } from '$lib/proto/carbonpanel/v1/common_pb';
	import type { ScopeableObject, ResourceActions } from '$lib/proto/carbonpanel/v1/role_pb';
	import {
		CreateRoleRequestSchema,
		DeleteRoleRequestSchema,
		GetPermissionMatrixRequestSchema,
		UpdatePermissionsRequestSchema
	} from '$lib/proto/carbonpanel/v1/role_pb';

	type PermSection = 'global' | 'scoped';

	let roles = $state<Role[]>([]);
	let resourceActions = $state<ResourceActions[]>([]);
	let permissionMatrix = $state<Record<string, Permission[]>>({});
	let availableObjects = $state<ScopeableObject[]>([]);
	let loading = $state(true);
	let canCreate = $derived($canCreateRoles);
	let canUpdate = $derived($canUpdateRoles);
	let canDelete = $derived($canDeleteRoles);

	let showCreateDialog = $state(false);
	let showPermissionsDialog = $state(false);
	let editingRole = $state<Role | null>(null);
	let editingPermissions = $state<Record<string, boolean>>({});
	let savingPermissions = $state(false);
	let activeSection = $state<PermSection>('global');

	// Scoped permissions state
	let scopedPermissions = $state<
		{ resource: string; action: string; objectId: string; objectName: string }[]
	>([]);
	let scopedResource = $state('');

	let newRoleForm = $state({
		name: '',
		description: '',
		isDefault: false
	});
	let roleNameError = $state('');

	function resetCreateForm() {
		newRoleForm = { name: '', description: '', isDefault: false };
		roleNameError = '';
	}

	function closeCreateDialog() {
		showCreateDialog = false;
		resetCreateForm();
	}

	const navItems: { id: PermSection; label: string; icon: typeof Shield }[] = [
		{ id: 'global', label: 'Global Permissions', icon: Shield },
		{ id: 'scoped', label: 'Scoped Permissions', icon: Target }
	];

	let scopeableResources = $derived([...new Set(availableObjects.map((o) => o.resource))]);

	// Map resource → scope source (e.g., "files" → "servers")
	let scopeSourceMap = $derived.by(() => {
		const map: Record<string, string> = {};
		for (const obj of availableObjects) {
			if (obj.scopeSource && !map[obj.resource]) {
				map[obj.resource] = obj.scopeSource;
			}
		}
		return map;
	});

	let scopedResourceActions = $derived(
		scopedResource
			? (resourceActions.find((ra) => ra.resource === scopedResource)?.actions ?? [])
			: []
	);

	let filteredObjects = $derived(
		scopedResource ? availableObjects.filter((o) => o.resource === scopedResource) : []
	);

	let totalPermCount = $derived(Object.values(editingPermissions).filter(Boolean).length);

	let scopedCount = $derived(scopedPermissions.length);

	let allActions = $derived([...new Set(resourceActions.flatMap((ra) => ra.actions))].sort());

	function hasFullAccess(roleName: string): boolean {
		const perms = permissionMatrix[roleName] || [];
		return perms.some((p) => p.resource === '*' && p.action === '*');
	}

	function formatResourceName(resource: string): string {
		return resource.replace(/_/g, ' ');
	}

	function getResourcePermCount(resource: string): number {
		const ra = resourceActions.find((r) => r.resource === resource);
		if (!ra) return 0;
		return ra.actions.filter((act) => editingPermissions[`${resource}:${act}`]).length;
	}

	async function loadRoles() {
		loading = true;
		try {
			const matrixRequest = create(GetPermissionMatrixRequestSchema, { includeObjects: true });
			const [rolesResponse, matrixResponse] = await Promise.all([
				rpcClient.role.listRoles({}),
				rpcClient.role.getPermissionMatrix(matrixRequest)
			]);
			roles = rolesResponse.roles;
			resourceActions = matrixResponse.resourceActions;
			availableObjects = matrixResponse.availableObjects;

			const matrix: Record<string, Permission[]> = {};
			for (const [roleName, rolePerms] of Object.entries(matrixResponse.rolePermissions)) {
				matrix[roleName] = rolePerms.permissions;
			}
			permissionMatrix = matrix;
		} catch (error: unknown) {
			toast.error('Failed to load roles');
			console.error(error);
		} finally {
			loading = false;
		}
	}

	async function createRole() {
		if (!newRoleForm.name) {
			roleNameError = 'Role name is required';
			toast.error('Role name is required');
			return;
		}
		roleNameError = '';

		try {
			const request = create(CreateRoleRequestSchema, {
				name: newRoleForm.name,
				description: newRoleForm.description,
				isDefault: newRoleForm.isDefault
			});
			await rpcClient.role.createRole(request);

			toast.success('Role created');
			showCreateDialog = false;
			resetCreateForm();
			await loadRoles();
		} catch (error: unknown) {
			toast.error(error instanceof Error ? error.message : 'Failed to create role');
		}
	}

	let pendingDelete = $state<Role | null>(null);
	let confirmOpen = $state(false);

	async function deleteRole(role: Role) {
		if (role.isSystem) {
			toast.error('Cannot delete system roles');
			return;
		}
		pendingDelete = role;
		confirmOpen = true;
	}

	async function confirmDeleteRole() {
		const role = pendingDelete;
		if (!role) return;
		try {
			const request = create(DeleteRoleRequestSchema, { id: role.id });
			await rpcClient.role.deleteRole(request);

			toast.success('Role deleted');
			await loadRoles();
		} catch (error: unknown) {
			toast.error(error instanceof Error ? error.message : 'Failed to delete role');
		} finally {
			pendingDelete = null;
		}
	}

	function openPermissionsDialog(role: Role) {
		editingRole = role;
		activeSection = 'global';
		scopedResource = '';

		const permMap: Record<string, boolean> = {};
		const scoped: typeof scopedPermissions = [];
		const rolePerms = permissionMatrix[role.name] || [];

		for (const perm of rolePerms) {
			if (perm.resource === '*' && perm.action === '*') {
				for (const ra of resourceActions) {
					for (const act of ra.actions) {
						permMap[`${ra.resource}:${act}`] = true;
					}
				}
			} else if (perm.objectId && perm.objectId !== '*') {
				const obj = availableObjects.find((o) => o.id === perm.objectId);
				scoped.push({
					resource: perm.resource,
					action: perm.action,
					objectId: perm.objectId,
					objectName: obj?.name || perm.objectId
				});
			} else {
				permMap[`${perm.resource}:${perm.action}`] = true;
			}
		}
		editingPermissions = permMap;
		scopedPermissions = scoped;
		showPermissionsDialog = true;
	}

	async function savePermissions() {
		if (!editingRole) return;
		savingPermissions = true;

		const permissions: { resource: string; action: string; objectId: string }[] = [];

		for (const [key, enabled] of Object.entries(editingPermissions)) {
			if (enabled) {
				const [resource, action] = key.split(':');
				permissions.push({ resource, action, objectId: '*' });
			}
		}

		for (const sp of scopedPermissions) {
			permissions.push({
				resource: sp.resource,
				action: sp.action,
				objectId: sp.objectId
			});
		}

		try {
			const request = create(UpdatePermissionsRequestSchema, {
				roleName: editingRole.name,
				permissions
			});
			await rpcClient.role.updatePermissions(request);

			toast.success('Permissions updated');
			showPermissionsDialog = false;
			editingRole = null;
			await loadRoles();
		} catch (error: unknown) {
			toast.error(error instanceof Error ? error.message : 'Failed to update permissions');
		} finally {
			savingPermissions = false;
		}
	}

	function togglePermission(key: string) {
		editingPermissions = {
			...editingPermissions,
			[key]: !editingPermissions[key]
		};
	}

	function toggleResourceAll(resource: string) {
		const ra = resourceActions.find((r) => r.resource === resource);
		if (!ra) return;
		const allEnabled = ra.actions.every((act) => editingPermissions[`${resource}:${act}`]);
		const updated = { ...editingPermissions };
		for (const act of ra.actions) {
			updated[`${resource}:${act}`] = !allEnabled;
		}
		editingPermissions = updated;
	}

	function isResourceAllChecked(resource: string): boolean {
		const ra = resourceActions.find((r) => r.resource === resource);
		if (!ra) return false;
		return ra.actions.every((act) => editingPermissions[`${resource}:${act}`]);
	}

	function isResourceIndeterminate(resource: string): boolean {
		const ra = resourceActions.find((r) => r.resource === resource);
		if (!ra) return false;
		const checked = ra.actions.filter((act) => editingPermissions[`${resource}:${act}`]).length;
		return checked > 0 && checked < ra.actions.length;
	}

	function isScopedChecked(resource: string, action: string, objectId: string): boolean {
		return scopedPermissions.some(
			(sp) => sp.resource === resource && sp.action === action && sp.objectId === objectId
		);
	}

	function toggleScopedPermission(
		resource: string,
		action: string,
		objectId: string,
		objectName: string
	) {
		const index = scopedPermissions.findIndex(
			(sp) => sp.resource === resource && sp.action === action && sp.objectId === objectId
		);
		if (index >= 0) {
			scopedPermissions = scopedPermissions.filter((_, i) => i !== index);
		} else {
			scopedPermissions = [...scopedPermissions, { resource, action, objectId, objectName }];
		}
	}

	onMount(() => {
		loadRoles();
	});
</script>

<div class="space-y-4">
	<div class="flex items-center justify-between">
		<p class="text-sm text-muted-foreground">Manage roles and their permissions</p>
		{#if canCreate}
			<CarbonButton
				onclick={() => {
					roleNameError = '';
					showCreateDialog = true;
				}}
			>
				<Plus class="mr-2 h-4 w-4" />
				Create Role
			</CarbonButton>
		{/if}
	</div>

	<Card>
		<CardContent>
			{#if loading}
				<div class="flex items-center justify-center py-16">
					<div class="space-y-3 text-center">
						<Loader2 class="mx-auto h-8 w-8 animate-spin text-primary" />
						<div class="text-muted-foreground">Loading roles…</div>
					</div>
				</div>
			{:else}
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>Description</TableHead>
							<TableHead>Type</TableHead>
							<TableHead>Default</TableHead>
							<TableHead>Permissions</TableHead>
							{#if canDelete}
								<TableHead class="text-right">Actions</TableHead>
							{/if}
						</TableRow>
					</TableHeader>
					<TableBody>
						{#each roles as role (role.id)}
							<TableRow>
								<TableCell class="max-w-[160px] font-medium whitespace-nowrap"
									><span class="block truncate" title={role.name}>{role.name}</span></TableCell
								>
								<TableCell class="max-w-[240px] whitespace-nowrap text-muted-foreground"
									><span class="block truncate" title={role.description || ''}
										>{role.description || '-'}</span
									></TableCell
								>
								<TableCell>
									{#if role.isSystem}
										<Badge variant="secondary" class="whitespace-nowrap">System</Badge>
									{:else}
										<Badge variant="outline" class="whitespace-nowrap">Custom</Badge>
									{/if}
								</TableCell>
								<TableCell>
									{#if role.isDefault}
										<Check class="h-4 w-4 text-green-500" />
									{:else}
										<X class="h-4 w-4 text-muted-foreground" />
									{/if}
								</TableCell>
								<TableCell class="whitespace-nowrap">
									{#if hasFullAccess(role.name)}
										<Badge variant="destructive" class="whitespace-nowrap">Full Access</Badge>
									{:else if canUpdate}
										<CarbonButton
											size="sm"
											kind="tertiary"
											onclick={() => openPermissionsDialog(role)}
										>
											<Edit class="mr-1 h-3 w-3" />
											Edit ({role.permissions?.length || 0})
										</CarbonButton>
									{:else}
										<span class="text-sm text-muted-foreground"
											>{role.permissions?.length || 0} permissions</span
										>
									{/if}
								</TableCell>
								{#if canDelete}
									<TableCell class="text-right whitespace-nowrap">
										{#if !role.isSystem}
											<CarbonButton
												size="sm"
												kind="tertiary"
												onclick={() => deleteRole(role)}
												aria-label={`Delete role ${role.name}`}
												title="Delete role"
											>
												<Trash2 class="h-4 w-4" />
											</CarbonButton>
										{/if}
									</TableCell>
								{/if}
							</TableRow>
						{/each}
					</TableBody>
				</Table>
			{/if}
		</CardContent>
	</Card>
</div>

<!-- Create Role Dialog -->
<Dialog
	open={showCreateDialog}
	onOpenChange={(open) => {
		if (!open) resetCreateForm();
		showCreateDialog = open;
	}}
>
	<DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
		<DialogHeader>
			<DialogTitle>Create New Role</DialogTitle>
			<DialogDescription>Create a custom role with specific permissions.</DialogDescription>
		</DialogHeader>

		<div class="space-y-4">
			<CarbonTextInput
				id="role-name"
				label="Role Name"
				type="text"
				bind:value={newRoleForm.name}
				placeholder="e.g., moderator"
				error={roleNameError}
				required
				oninput={() => (roleNameError = '')}
			/>
			<CarbonTextInput
				id="role-desc"
				label="Description"
				type="text"
				bind:value={newRoleForm.description}
				placeholder="What this role is for"
			/>
			<div class="flex items-center space-x-2">
				<Switch
					id="role-default"
					checked={newRoleForm.isDefault}
					onCheckedChange={(checked) => (newRoleForm.isDefault = checked)}
				/>
				<Label for="role-default">Assign to new users by default</Label>
			</div>
		</div>

		<DialogFooter>
			<CarbonButton kind="tertiary" onclick={closeCreateDialog}>Cancel</CarbonButton>
			<CarbonButton onclick={createRole}>Create role</CarbonButton>
		</DialogFooter>
	</DialogContent>
</Dialog>

<!-- Permissions Editor - Full-size Dialog with Sidebar -->
<Dialog open={showPermissionsDialog} onOpenChange={(open) => (showPermissionsDialog = open)}>
	<DialogContent
		class="flex h-[85vh]! w-[95vw]! max-w-6xl! flex-col gap-0! overflow-hidden p-0!"
		showCloseButton={false}
	>
		<div class="flex h-full min-h-0 flex-col md:flex-row">
			<!-- Sidebar: full-width compact bar below md, fixed column from md up -->
			<div
				class="flex w-full shrink-0 flex-col border-b bg-muted/30 md:w-64 md:border-r md:border-b-0"
			>
				<!-- Sidebar Header -->
				<div class="border-b p-3 md:p-6">
					<div class="flex items-center gap-3">
						<div
							class="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 md:h-12 md:w-12"
						>
							<KeyRound class="h-4 w-4 text-primary md:h-6 md:w-6" />
						</div>
						<div class="min-w-0 flex-1">
							<h3 class="truncate font-semibold">{editingRole?.name}</h3>
							<p class="mt-0.5 text-xs text-muted-foreground">
								{editingRole?.isSystem ? 'System role' : 'Custom role'}
							</p>
						</div>
					</div>
				</div>

				<!-- Navigation: horizontal below md, vertical list from md up -->
				<nav class="flex gap-1 overflow-x-auto p-2 md:block md:flex-1 md:space-y-1 md:p-4">
					{#each navItems as item (item.id)}
						{@const Icon = item.icon}
						<button
							onclick={() => (activeSection = item.id)}
							class="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-left transition-colors md:w-full md:flex-none md:justify-start md:gap-3 md:px-4 md:py-3 {activeSection ===
							item.id
								? 'bg-primary text-primary-foreground'
								: 'text-muted-foreground hover:bg-muted hover:text-foreground'}"
						>
							<Icon class="hidden h-5 w-5 md:block" />
							<span class="min-w-0 truncate font-medium md:flex-1">{item.label}</span>
							{#if item.id === 'global'}
								<span class="text-xs opacity-75">{totalPermCount}</span>
							{:else if item.id === 'scoped'}
								<span class="text-xs opacity-75">{scopedCount}</span>
							{/if}
						</button>
					{/each}
				</nav>

				<!-- Sidebar Footer: explanatory copy is desktop-only to keep the matrix reachable on phones -->
				<div class="hidden border-t p-4 md:block">
					<div class="rounded-lg bg-muted/50 p-4">
						<p class="mb-1 text-sm font-medium">Permission Model</p>
						<p class="text-xs text-muted-foreground">
							Global permissions apply to all objects. Scoped permissions target specific objects
							like individual servers.
						</p>
					</div>
				</div>
			</div>

			<!-- Main Content -->
			<div class="flex min-h-0 min-w-0 flex-1 flex-col">
				<!-- Content Header -->
				<div
					class="flex items-center justify-between gap-3 border-b bg-muted/30 px-4 py-4 md:px-8 md:py-6"
				>
					<div>
						<h2 class="text-xl font-semibold tracking-tight md:text-2xl">
							{#if activeSection === 'global'}Global Permissions
							{:else}Scoped Permissions
							{/if}
						</h2>
						<p class="mt-1 text-sm text-muted-foreground md:text-base">
							{#if activeSection === 'global'}Toggle access to resources and their actions
							{:else}Grant access to specific objects instead of all objects of a type
							{/if}
						</p>
					</div>
					<CarbonButton
						kind="ghost"
						size="sm"
						iconOnly
						onclick={() => (showPermissionsDialog = false)}
						aria-label="Close permissions editor"
						title="Close"
						class="h-10 w-10 shrink-0"
					>
						<X class="h-5 w-5" />
					</CarbonButton>
				</div>

				<!-- Scrollable Content Area -->
				<div class="min-h-0 flex-1 overflow-y-auto p-4 md:p-8">
					{#if activeSection === 'global'}
						<!-- Global Permissions Matrix -->
						<div class="overflow-x-auto rounded-lg border">
							<Table>
								<TableHeader>
									<TableRow class="bg-muted/50">
										<TableHead class="sticky left-0 z-10 w-50 border-r bg-muted/50"
											>Resource</TableHead
										>
										{#each allActions as action (action)}
											<TableHead class="px-3 text-center">
												<span class="text-xs font-medium capitalize">{action}</span>
											</TableHead>
										{/each}
									</TableRow>
								</TableHeader>
								<TableBody>
									{#each resourceActions as ra (ra.resource)}
										{@const count = getResourcePermCount(ra.resource)}
										{@const total = ra.actions.length}
										<TableRow class="hover:bg-muted/30">
											<TableCell class="sticky left-0 z-10 border-r bg-background font-medium">
												<div class="flex items-center gap-2">
													<Checkbox
														checked={isResourceAllChecked(ra.resource)}
														indeterminate={isResourceIndeterminate(ra.resource)}
														onCheckedChange={() => toggleResourceAll(ra.resource)}
													/>
													<span class="text-sm capitalize">{formatResourceName(ra.resource)}</span>
													{#if count > 0}
														<Badge variant="secondary" class="ml-auto px-1.5 py-0 text-xs"
															>{count}/{total}</Badge
														>
													{/if}
												</div>
											</TableCell>
											{#each allActions as action (action)}
												{@const key = `${ra.resource}:${action}`}
												{@const hasAction = ra.actions.includes(action)}
												{@const checked = hasAction && (editingPermissions[key] || false)}
												<TableCell class="px-3 text-center">
													{#if hasAction}
														<div class="flex justify-center">
															<Checkbox {checked} onCheckedChange={() => togglePermission(key)} />
														</div>
													{:else}
														<span class="text-muted-foreground/20">—</span>
													{/if}
												</TableCell>
											{/each}
										</TableRow>
									{/each}
								</TableBody>
							</Table>
						</div>
					{:else}
						<!-- Scoped Permissions -->
						{#if scopeableResources.length === 0}
							<div
								class="flex flex-col items-center justify-center rounded-xl border border-dashed py-16 text-center"
							>
								<Target class="mb-4 h-12 w-12 text-muted-foreground/50" />
								<h3 class="mb-1 font-medium">No scopeable resources</h3>
								<p class="max-w-sm text-sm text-muted-foreground">
									No objects exist yet to scope permissions to. Create resources like servers first.
								</p>
							</div>
						{:else}
							<div class="space-y-6">
								<!-- Resource type picker -->
								<div class="flex flex-wrap gap-2">
									{#each scopeableResources as res (res)}
										{@const objectCount = availableObjects.filter((o) => o.resource === res).length}
										{@const source = scopeSourceMap[res]}
										{@const isForeign = source && source !== res}
										<button
											onclick={() => (scopedResource = scopedResource === res ? '' : res)}
											class="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium capitalize transition-colors {scopedResource ===
											res
												? 'bg-primary text-primary-foreground'
												: 'bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground'}"
										>
											{formatResourceName(res)}
											{#if isForeign}
												<span class="text-xs normal-case opacity-60"
													>via {formatResourceName(source)}</span
												>
											{/if}
											<span class="text-xs opacity-75">({objectCount})</span>
										</button>
									{/each}
								</div>

								{#if scopedResource}
									{@const activeSource = scopeSourceMap[scopedResource]}
									{@const activeForeign = activeSource && activeSource !== scopedResource}
									{#if filteredObjects.length === 0}
										<div
											class="flex flex-col items-center justify-center rounded-xl border border-dashed py-12 text-center"
										>
											<ShieldAlert class="mb-3 h-10 w-10 text-muted-foreground/50" />
											<h3 class="mb-1 font-medium">
												No {formatResourceName(activeForeign ? activeSource : scopedResource)}
											</h3>
											<p class="text-sm text-muted-foreground">
												{#if activeForeign}
													No {formatResourceName(activeSource)} exist to scope {formatResourceName(
														scopedResource
													)} permissions.
												{:else}
													No {formatResourceName(scopedResource)} exist yet to scope permissions to.
												{/if}
											</p>
										</div>
									{:else}
										<div class="overflow-x-auto rounded-lg border">
											<Table>
												<TableHeader>
													<TableRow class="bg-muted/50">
														<TableHead class="sticky left-0 z-10 w-50 border-r bg-muted/50">
															<span class="capitalize"
																>{formatResourceName(
																	activeForeign ? activeSource : scopedResource
																)}</span
															>
															{#if activeForeign}
																<div class="text-xs font-normal text-muted-foreground normal-case">
																	scoping {formatResourceName(scopedResource)}
																</div>
															{/if}
														</TableHead>
														{#each scopedResourceActions as action (action)}
															{@const coveredByGlobal =
																editingPermissions[`${scopedResource}:${action}`] || false}
															<TableHead class="px-3 text-center">
																<span
																	class="text-xs font-medium capitalize {coveredByGlobal
																		? 'opacity-50'
																		: ''}">{action}</span
																>
																{#if coveredByGlobal}
																	<div class="text-xs font-normal text-muted-foreground">
																		(global)
																	</div>
																{/if}
															</TableHead>
														{/each}
													</TableRow>
												</TableHeader>
												<TableBody>
													{#each filteredObjects as obj (obj.id)}
														<TableRow class="hover:bg-muted/30">
															<TableCell
																class="sticky left-0 z-10 border-r bg-background font-medium"
															>
																<span class="text-sm">{obj.name}</span>
															</TableCell>
															{#each scopedResourceActions as action (action)}
																{@const coveredByGlobal =
																	editingPermissions[`${scopedResource}:${action}`] || false}
																{@const checked = isScopedChecked(scopedResource, action, obj.id)}
																<TableCell class="px-3 text-center">
																	<div
																		class="flex justify-center {coveredByGlobal
																			? 'opacity-40'
																			: ''}"
																	>
																		<Checkbox
																			checked={checked || coveredByGlobal}
																			disabled={coveredByGlobal}
																			onCheckedChange={() =>
																				toggleScopedPermission(
																					scopedResource,
																					action,
																					obj.id,
																					obj.name
																				)}
																		/>
																	</div>
																</TableCell>
															{/each}
														</TableRow>
													{/each}
												</TableBody>
											</Table>
										</div>
									{/if}
								{:else}
									<div
										class="flex flex-col items-center justify-center rounded-xl border border-dashed py-12 text-center"
									>
										<Target class="mb-3 h-10 w-10 text-muted-foreground/50" />
										<p class="text-sm text-muted-foreground">
											Select a resource type above to manage scoped permissions
										</p>
									</div>
								{/if}
							</div>
						{/if}
					{/if}
				</div>

				<!-- Footer -->
				<div
					class="flex flex-wrap items-center justify-end gap-3 border-t bg-muted/30 px-4 py-4 md:px-8 md:py-5"
				>
					<CarbonButton
						kind="tertiary"
						onclick={() => (showPermissionsDialog = false)}
						class="h-11 px-6"
					>
						Cancel
					</CarbonButton>
					<CarbonButton
						onclick={savePermissions}
						disabled={savingPermissions}
						class="h-11 gap-2 px-8"
					>
						{#if savingPermissions}
							<Loader2 class="h-4 w-4 animate-spin" />
							Saving…
						{:else}
							<Save class="h-4 w-4" />
							Save permissions
						{/if}
					</CarbonButton>
				</div>
			</div>
		</div>
	</DialogContent>
</Dialog>
<CarbonConfirm
	bind:open={confirmOpen}
	title="Delete role?"
	message="Users with this role lose its permissions. This cannot be undone."
	confirmLabel="Delete role"
	danger
	onconfirm={confirmDeleteRole}
	onclose={() => (pendingDelete = null)}
>
	{#snippet details()}
		{#if pendingDelete}{pendingDelete.name}{/if}
	{/snippet}
</CarbonConfirm>
