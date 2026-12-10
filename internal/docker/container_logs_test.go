// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package docker

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/moby/moby/api/pkg/stdcopy"
	"github.com/moby/moby/client"
)

func TestTailContainerLogsPreservesTimeline(t *testing.T) {
	want := []string{
		"2026-01-01T00:00:01Z starting",
		"2026-01-01T00:00:02Z warning",
		"2026-01-01T00:00:03Z stopped",
	}
	var framed bytes.Buffer
	writeExecFrame(t, &framed, stdcopy.Stdout, want[0]+"\n")
	writeExecFrame(t, &framed, stdcopy.Stderr, want[1]+"\r\n")
	writeExecFrame(t, &framed, stdcopy.Stdout, want[2])
	for _, tc := range []struct {
		name string
		tty  bool
		body string
	}{
		{"multiplexed stdout and stderr", false, framed.String()},
		{"raw TTY", true, strings.Join(want, "\r\n")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/_ping":
					w.Header().Set("API-Version", "1.45")
				case "/v1.45/containers/game/json":
					w.Header().Set("Content-Type", "application/json")
					_, _ = fmt.Fprintf(w, `{"Config":{"Tty":%t}}`, tc.tty)
				case "/v1.45/containers/game/logs":
					query := r.URL.Query()
					if query.Get("stdout") != "1" || query.Get("stderr") != "1" || query.Get("timestamps") != "1" || query.Get("tail") != "3" || query.Get("follow") == "1" {
						t.Errorf("unexpected one-shot log request: %v", query)
					}
					_, _ = w.Write([]byte(tc.body))
				default:
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(api.Close)
			sdk, err := NewAPIClient(client.WithHost(fakeDockerHost(t, api)))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = sdk.Close() })

			c := &Client{docker: sdk}
			got, err := c.TailContainerLogs(t.Context(), "game", 3)
			if err != nil || !slices.Equal(got, want) {
				t.Fatalf("TailContainerLogs = %q, %v; want %q", got, err, want)
			}
		})
	}
}
