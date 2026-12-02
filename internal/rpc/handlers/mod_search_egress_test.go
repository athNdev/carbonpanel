// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package handlers

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/athNdev/carbon-panel/pkg/logger"
)

// egressProxyRecorder captures what an httptest proxy actually received.
type egressProxyRecorder struct {
	mu      sync.Mutex
	targets []string
}

func (r *egressProxyRecorder) record(req *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.targets = append(r.targets, req.URL.String())
}

func (r *egressProxyRecorder) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.targets)
}

// egressProxyListener counts accepted connections, so a refused destination can
// prove the proxy was never contacted rather than only that it sent no response.
type egressProxyListener struct {
	net.Listener
	accepted atomic.Int32
}

func (l *egressProxyListener) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if err == nil {
		l.accepted.Add(1)
	}
	return conn, err
}

func newEgressProxyFixture(t *testing.T, handler http.Handler) (*httptest.Server, *egressProxyListener) {
	t.Helper()
	server := httptest.NewUnstartedServer(handler)
	listener := &egressProxyListener{Listener: server.Listener}
	server.Listener = listener
	server.Start()
	t.Cleanup(server.Close)
	return server, listener
}

func modrinthProxyFixture(t *testing.T, recorder *egressProxyRecorder) (*httptest.Server, *egressProxyListener) {
	t.Helper()
	return newEgressProxyFixture(t, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		recorder.record(req)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"hits":[{"project_id":"AANobbMI","slug":"sodium","title":"Sodium","description":"fast","client_side":"required","server_side":"optional"}],"total_hits":1,"limit":25,"offset":0}`)
	}))
}

// TestProviderRequestsUseConfiguredEgressProxy proves the production manager
// constructs its provider client from the opt-in setting: the proxy receives the
// Modrinth request and the provider response is returned to the caller.
func TestProviderRequestsUseConfiguredEgressProxy(t *testing.T) {
	t.Setenv("DISCO_ALLOW_LOOPBACK_TEST", "")

	var recorder egressProxyRecorder
	proxy, _ := modrinthProxyFixture(t, &recorder)

	manager := NewModOnlineManager(nil, logger.New(), nil, nil, ModOnlineOptions{
		ModrinthBaseURL:        "http://1.1.1.1/v2",
		ProviderEgressProxyURL: proxy.URL,
	})

	results := manager.searchModrinthType(context.Background(), "", "CarbonTest/1.0", "mod", "sodium", "", "", nil)
	if len(results) != 1 || results[0].Slug != "sodium" {
		t.Fatalf("provider response was not returned through the proxy: %+v", results)
	}
	if got := recorder.count(); got != 1 {
		t.Fatalf("proxy saw %d requests, want exactly 1", got)
	}
}

// TestHangarRequestsUseConfiguredEgressProxy proves the plugin-native Hangar
// client is built on the same provider client, so proxy-only deployments can
// browse and resolve plugin downloads.
func TestHangarRequestsUseConfiguredEgressProxy(t *testing.T) {
	t.Setenv("DISCO_ALLOW_LOOPBACK_TEST", "")

	var recorder egressProxyRecorder
	proxy, _ := newEgressProxyFixture(t, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		recorder.record(req)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"pagination":{"count":1,"limit":25,"offset":0},"result":[{"id":31,"name":"ViaVersion","namespace":{"owner":"ViaVersion","slug":"ViaVersion"},"stats":{"downloads":1},"supportedPlatforms":{"PAPER":["1.21.1"]}}]}`)
	}))

	manager := NewModOnlineManager(nil, logger.New(), nil, nil, ModOnlineOptions{
		HangarBaseURL:          "http://1.1.1.1/api/v1",
		ProviderEgressProxyURL: proxy.URL,
	})

	results := manager.searchHangar(context.Background(), "CarbonTest/1.0", "via", "paper", "1.21.1", nil)
	if len(results) != 1 || results[0].Slug != "ViaVersion" {
		t.Fatalf("Hangar response was not returned through the proxy: %+v", results)
	}
	if got := recorder.count(); got != 1 {
		t.Fatalf("proxy saw %d Hangar requests, want exactly 1", got)
	}
}

// TestProviderProxyRefusesLoopbackDestinationBeforeConnecting proves the
// configured proxy never becomes an SSRF escape hatch: a loopback destination is
// rejected by the local egress policy before the proxy is contacted.
func TestProviderProxyRefusesLoopbackDestinationBeforeConnecting(t *testing.T) {
	t.Setenv("DISCO_ALLOW_LOOPBACK_TEST", "")

	var recorder egressProxyRecorder
	proxy, listener := modrinthProxyFixture(t, &recorder)

	manager := NewModOnlineManager(nil, logger.New(), nil, nil, ModOnlineOptions{
		ModrinthBaseURL:        "http://127.0.0.1:9/v2",
		ProviderEgressProxyURL: proxy.URL,
	})

	results := manager.searchModrinthType(context.Background(), "", "CarbonTest/1.0", "mod", "sodium", "", "", nil)
	if len(results) != 0 {
		t.Fatalf("loopback destination returned provider results: %+v", results)
	}
	if got := recorder.count(); got != 0 {
		t.Fatalf("loopback destination reached the proxy: %d requests", got)
	}
	if got := listener.accepted.Load(); got != 0 {
		t.Fatalf("loopback destination opened %d proxy connections", got)
	}
}

// TestProviderClientIgnoresEnvironmentProxyWithoutOptIn proves that an empty
// provider_egress_proxy_url keeps provider egress direct even when the generic
// HTTP_PROXY/HTTPS_PROXY variables are set.
func TestProviderClientIgnoresEnvironmentProxyWithoutOptIn(t *testing.T) {
	t.Setenv("DISCO_ALLOW_LOOPBACK_TEST", "")

	var recorder egressProxyRecorder
	fakeProxy, listener := modrinthProxyFixture(t, &recorder)
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
		t.Setenv(key, fakeProxy.URL)
	}
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")

	manager := NewModOnlineManager(nil, logger.New(), nil, nil, ModOnlineOptions{
		ModrinthBaseURL: "http://192.0.2.1/v2",
	})
	transport, ok := manager.httpClient.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected provider transport %T", manager.httpClient.Transport)
	}
	if transport.Proxy != nil {
		t.Fatal("provider client without opt-in inherited an environment proxy")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	_ = manager.searchModrinthType(ctx, "", "CarbonTest/1.0", "mod", "sodium", "", "", nil)

	if got := recorder.count(); got != 0 {
		t.Fatalf("environment proxy received %d provider requests without opt-in", got)
	}
	if got := listener.accepted.Load(); got != 0 {
		t.Fatalf("environment proxy accepted %d connections without opt-in", got)
	}
}

// TestInvalidProviderProxyFailsClosed proves a proxy endpoint rejected at
// construction does not silently fall back to direct provider egress.
func TestInvalidProviderProxyFailsClosed(t *testing.T) {
	manager := NewModOnlineManager(nil, logger.New(), nil, nil, ModOnlineOptions{
		ModrinthBaseURL:        "http://1.1.1.1/v2",
		ProviderEgressProxyURL: "socks5://proxy.example:1080",
	})

	results := manager.searchModrinthType(context.Background(), "", "CarbonTest/1.0", "mod", "sodium", "", "", nil)
	if len(results) != 0 {
		t.Fatalf("invalid proxy produced provider results: %+v", results)
	}
}
