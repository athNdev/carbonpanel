// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package db

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// The repeated-target fence belongs to the reviewed/fenced seam only. The
// unfenced seam keeps its replace/refresh behaviour, because a scheduled
// modpack update stages the constant target "modpack" again in the same batch.
func TestStagedContentDedupeIsFencedOnly(t *testing.T) {
	ctx := context.Background()
	store := newStagedTestStore(t, "srv-content-dedupe")

	modpackRow := func(fileName string) *StagedContentChange {
		return &StagedContentChange{
			ServerID:   "srv-content-dedupe",
			Kind:       StagedKindModpack,
			Action:     StagedActionReplace,
			TargetPath: "modpack",
			StagePath:  ".carbon-panel/staged/" + fileName + "/tree",
			FileName:   fileName,
		}
	}
	first, err := store.AddStagedContent(ctx, modpackRow("first"))
	require.NoError(t, err)
	second, err := store.AddStagedContent(ctx, modpackRow("second"))
	require.NoError(t, err, "a second unfenced modpack stage must refresh the already-staged pack")
	require.NotEqual(t, first.ID, second.ID)

	batch, err := store.OpenUpdateBatch(ctx, "srv-content-dedupe")
	require.NoError(t, err)
	require.NotNil(t, batch)
	rows, err := store.ListBatchContent(ctx, batch.ID)
	require.NoError(t, err)
	require.Len(t, rows, 2, "both unfenced modpack stages stay in the batch")

	datapackRow := func(fileName string) *StagedContentChange {
		return &StagedContentChange{
			ServerID:   "srv-content-dedupe",
			Kind:       StagedKindDatapack,
			Action:     StagedActionInstall,
			TargetPath: "world/datapacks/" + fileName,
			StagePath:  ".carbon-panel/staged/" + fileName + "/" + fileName,
			FileName:   fileName,
		}
	}
	_, err = store.AddStagedContentExpectingRevision(ctx, datapackRow("pack.zip"), batch.ID, batch.Revision)
	require.NoError(t, err)
	_, err = store.AddStagedContentExpectingRevision(ctx, datapackRow("pack.zip"), batch.ID, batch.Revision)
	require.ErrorIs(t, err, ErrUpdateBatchConflict, "the fenced seam still refuses a repeated target")

	rows, err = store.ListBatchContent(ctx, batch.ID)
	require.NoError(t, err)
	require.Len(t, rows, 3, "the refused fenced stage added no row")
}
