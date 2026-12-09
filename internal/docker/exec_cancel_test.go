// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package docker

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"sync"
	"testing"
	"time"

	stdcopy "github.com/moby/moby/api/pkg/stdcopy"
)

func writeExecFrame(t *testing.T, dst *bytes.Buffer, stream stdcopy.StdType, payload string) {
	t.Helper()
	header := make([]byte, 8)
	header[0] = byte(stream)
	binary.BigEndian.PutUint32(header[4:], uint32(len(payload)))
	dst.Write(header)
	dst.WriteString(payload)
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

// A read blocked in the hijacked attach stream must be released by the
// context deadline; otherwise an unresponsive container leaks the exec
// connection past the caller's timeout.
func TestDemuxExecStreamCancelUnblocksBlockedReader(t *testing.T) {
	pr, pw := io.Pipe()
	t.Cleanup(func() {
		_ = pr.Close()
		_ = pw.Close()
	})

	started := make(chan struct{})
	var startOnce sync.Once
	reader := readerFunc(func(p []byte) (int, error) {
		startOnce.Do(func() { close(started) })
		return pr.Read(p)
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	result := make(chan error, 1)
	go func() {
		result <- demuxExecStream(ctx, reader, func() { _ = pw.Close() }, io.Discard)
	}()

	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("copy never read from the attach stream")
	}

	cancel()

	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("demux error = %v, want context.Canceled", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("blocked exec stream did not return after cancellation")
	}
}

// Normal stream completion still returns the demultiplexed output.
func TestDemuxExecStreamReturnsOutputOnCompletion(t *testing.T) {
	var stream bytes.Buffer
	writeExecFrame(t, &stream, stdcopy.Stdout, "hello\n")
	writeExecFrame(t, &stream, stdcopy.Stderr, "warning\n")

	pr, pw := io.Pipe()
	go func() {
		_, _ = pw.Write(stream.Bytes())
		_ = pw.Close()
	}()

	var out bytes.Buffer
	if err := demuxExecStream(context.Background(), pr, func() { _ = pw.Close() }, &out); err != nil {
		t.Fatalf("demux error = %v", err)
	}
	if got, want := out.String(), "hello\nwarning\n"; got != want {
		t.Fatalf("output = %q, want %q", got, want)
	}
}
