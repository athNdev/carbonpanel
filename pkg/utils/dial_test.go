// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package utils

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// staticResolver is the fake resolution seam used to make address-family
// fallback independent of the test machine's routes.
type staticResolver struct {
	addrs []net.IPAddr
	err   error
}

func (r staticResolver) LookupIPAddr(context.Context, string) ([]net.IPAddr, error) {
	return r.addrs, r.err
}

// recordingDialer records every address the fallback helper attempts.
type recordingDialer struct {
	attempts []string
	connect  func(address string) (net.Conn, error)
}

func (d *recordingDialer) DialContext(_ context.Context, _, address string) (net.Conn, error) {
	d.attempts = append(d.attempts, address)
	return d.connect(address)
}

// TestFamilyFallbackDialerUsesWorkingIPv4WhenIPv6IsUnreachable is the OSS-501
// regression: the resolver lists an unreachable IPv6 address, but the helper
// still reaches the working IPv4 address instead of handing the hostname to a
// dialer that may pick the broken family.
func TestFamilyFallbackDialerUsesWorkingIPv4WhenIPv6IsUnreachable(t *testing.T) {
	var errUnreachable = errors.New("connect: network is unreachable")
	dialer := &recordingDialer{connect: func(address string) (net.Conn, error) {
		if strings.HasPrefix(address, "[") {
			return nil, errUnreachable
		}
		client, server := net.Pipe()
		t.Cleanup(func() {
			_ = client.Close()
			_ = server.Close()
		})
		return client, nil
	}}

	fallback := &FamilyFallbackDialer{
		Resolver: staticResolver{addrs: []net.IPAddr{
			{IP: net.ParseIP("2606:4700::6810:84e5")},
			{IP: net.ParseIP("104.16.132.229")},
		}},
		Dialer: dialer,
	}

	conn, err := fallback.DialContext(context.Background(), "tcp", "api.modrinth.com:443")
	if err != nil {
		t.Fatalf("working IPv4 was not reached: %v", err)
	}
	_ = conn.Close()

	if len(dialer.attempts) != 1 || dialer.attempts[0] != "104.16.132.229:443" {
		t.Fatalf("dial attempts = %v, want only the IPv4 address", dialer.attempts)
	}
}

// TestFamilyFallbackDialerTriesAllAddressesUntilOneConnects proves the helper
// is not just a family sorter: when the preferred attempt fails it still tries
// the remaining resolved address.
func TestFamilyFallbackDialerTriesAllAddressesUntilOneConnects(t *testing.T) {
	errUnreachable := errors.New("connect: network is unreachable")
	dialer := &recordingDialer{connect: func(address string) (net.Conn, error) {
		if strings.HasPrefix(address, "192.0.2.1:") {
			return nil, errUnreachable
		}
		client, server := net.Pipe()
		t.Cleanup(func() {
			_ = client.Close()
			_ = server.Close()
		})
		return client, nil
	}}

	fallback := &FamilyFallbackDialer{
		Resolver: staticResolver{addrs: []net.IPAddr{
			{IP: net.ParseIP("192.0.2.1")},
			{IP: net.ParseIP("2001:db8::5")},
		}},
		Dialer: dialer,
	}

	conn, err := fallback.DialContext(context.Background(), "tcp", "provider.example:443")
	if err != nil {
		t.Fatalf("fallback to the second address failed: %v", err)
	}
	_ = conn.Close()

	want := []string{"192.0.2.1:443", "[2001:db8::5]:443"}
	if len(dialer.attempts) != len(want) {
		t.Fatalf("dial attempts = %v, want %v", dialer.attempts, want)
	}
	for i := range want {
		if dialer.attempts[i] != want[i] {
			t.Fatalf("dial attempts = %v, want %v", dialer.attempts, want)
		}
	}
}

// TestFamilyFallbackDialerReportsTotalFailure proves a total failure is still
// a clear dial error naming the host and every attempted address.
func TestFamilyFallbackDialerReportsTotalFailure(t *testing.T) {
	errUnreachable := errors.New("connect: network is unreachable")
	dialer := &recordingDialer{connect: func(string) (net.Conn, error) {
		return nil, errUnreachable
	}}

	fallback := &FamilyFallbackDialer{
		Resolver: staticResolver{addrs: []net.IPAddr{
			{IP: net.ParseIP("192.0.2.1")},
			{IP: net.ParseIP("2001:db8::5")},
		}},
		Dialer: dialer,
	}

	_, err := fallback.DialContext(context.Background(), "tcp", "provider.example:443")
	if err == nil {
		t.Fatal("total address failure returned no error")
	}
	if !errors.Is(err, errUnreachable) {
		t.Fatalf("error does not retain the dial failure: %v", err)
	}
	for _, want := range []string{"provider.example", "192.0.2.1:443", "[2001:db8::5]:443"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not mention %q", err, want)
		}
	}
}

// TestFamilyFallbackDialerKeepsPolicyForEveryAttempt proves the existing
// dial-time IP policy (net.Dialer.ControlContext) still runs for each resolved
// address the helper attempts. A private IPv4 target is refused without ever
// opening a connection.
func TestFamilyFallbackDialerKeepsPolicyForEveryAttempt(t *testing.T) {
	var attempted []string
	dialer := &net.Dialer{ControlContext: func(_ context.Context, _, address string, _ syscall.RawConn) error {
		attempted = append(attempted, address)
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			host = address
		}
		return ValidateIP(net.ParseIP(host), false)
	}}

	fallback := &FamilyFallbackDialer{
		Resolver: staticResolver{addrs: []net.IPAddr{
			{IP: net.ParseIP("10.0.0.5")},
			{IP: net.ParseIP("10.0.0.6")},
		}},
		Dialer: dialer,
	}

	_, err := fallback.DialContext(context.Background(), "tcp", "provider.example:443")
	if err == nil {
		t.Fatal("private IPv4 target was not refused")
	}
	if !errors.Is(err, ErrBlockedIP) {
		t.Fatalf("error = %v, want %v", err, ErrBlockedIP)
	}
	want := []string{"10.0.0.5:443", "10.0.0.6:443"}
	if len(attempted) != len(want) {
		t.Fatalf("policy saw attempts %v, want %v", attempted, want)
	}
	for i := range want {
		if attempted[i] != want[i] {
			t.Fatalf("policy saw attempts %v, want %v", attempted, want)
		}
	}
}

// TestFamilyFallbackTransportKeepsEnvironmentProxy proves the direct provider
// and Docker manifest clients still honour HTTP_PROXY. ProxyFromEnvironment is
// deliberately used here, mirroring the production constructor.
func TestFamilyFallbackTransportKeepsEnvironmentProxy(t *testing.T) {
	var hits atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		hits.Add(1)
		_, _ = io.WriteString(w, "proxied:"+req.URL.String())
	}))
	t.Cleanup(proxy.Close)

	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"} {
		t.Setenv(key, proxy.URL)
	}
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")

	transport := NewFamilyFallbackTransport()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
	resp, err := client.Get("http://provider.invalid/images.json")
	if err != nil {
		t.Fatalf("request through the environment proxy failed: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read proxied response: %v", err)
	}
	if hits.Load() != 1 {
		t.Fatalf("proxy saw %d requests, want exactly 1", hits.Load())
	}
	if string(body) != "proxied:http://provider.invalid/images.json" {
		t.Fatalf("body = %q, want the proxied absolute URL", body)
	}
}
