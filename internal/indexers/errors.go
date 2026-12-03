package indexers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
)

// ProviderSearchUnavailablePrefix marks a total provider-outage error whose
// message has been reduced to provider names and classified error kinds. The
// UI preserves this prefix instead of replacing the whole message with a
// generic connection failure; keeping the marker stable lets both transports
// share one honest unavailable state.
const ProviderSearchUnavailablePrefix = "provider search unavailable:"

// indexer errors
type ErrorKind int

const (
	ErrAuth      ErrorKind = iota // 401/403 or missing API key
	ErrRateLimit                  // 429
	ErrNotFound                   // 404
	ErrNetwork                    // DNS failure, timeout, connection refused
	ErrAPI                        // Other non-2xx status codes
	ErrDecode                     // JSON decode failures
)

func (k ErrorKind) String() string {
	switch k {
	case ErrAuth:
		return "authentication error"
	case ErrRateLimit:
		return "rate limited"
	case ErrNotFound:
		return "not found"
	case ErrNetwork:
		return "network error"
	case ErrAPI:
		return "API error"
	case ErrDecode:
		return "decode error"
	default:
		return "unknown error"
	}
}

type IndexerError struct {
	Kind       ErrorKind
	Indexer    string
	StatusCode int
	URL        string
	Body       string
	Err        error
}

func (e *IndexerError) Error() string {
	base := fmt.Sprintf("%s: %s", e.Indexer, e.Kind)

	if e.StatusCode != 0 {
		base = fmt.Sprintf("%s (status %d)", base, e.StatusCode)
	}
	if e.URL != "" {
		base = fmt.Sprintf("%s url=%s", base, e.URL)
	}
	if e.Err != nil {
		base = fmt.Sprintf("%s: %v", base, e.Err)
	}
	if e.Body != "" {
		base = fmt.Sprintf("%s body=%s", base, e.Body)
	}
	return base
}

func (e *IndexerError) Unwrap() error {
	return e.Err
}

// It automatically classifies 401/403 as Auth, 404 as NotFound, 429 as RateLimit.
func NewAPIError(indexer string, statusCode int, url string, body string) *IndexerError {
	kind := ErrAPI
	switch statusCode {
	case 401, 403:
		kind = ErrAuth
	case 404:
		kind = ErrNotFound
	case 429:
		kind = ErrRateLimit
	}
	return &IndexerError{
		Kind:       kind,
		Indexer:    indexer,
		StatusCode: statusCode,
		URL:        url,
		Body:       body,
	}
}

// IndexerError for network-level failures like dns
func NewNetworkError(indexer string, url string, err error) *IndexerError {
	wrapped := err
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		wrapped = fmt.Errorf("DNS lookup failed for %s: %w", dnsErr.Name, err)
	}
	return &IndexerError{
		Kind:    ErrNetwork,
		Indexer: indexer,
		URL:     url,
		Err:     wrapped,
	}
}

// JSON decode failures.
func NewDecodeError(indexer string, url string, err error) *IndexerError {
	return &IndexerError{
		Kind:    ErrDecode,
		Indexer: indexer,
		URL:     url,
		Err:     err,
	}
}

// Missing API key configuration
func NewAuthConfigError(indexer string, msg string) *IndexerError {
	return &IndexerError{
		Kind:    ErrAuth,
		Indexer: indexer,
		Err:     errors.New(msg),
	}
}

// Reports whether the error is a rate-limit error
func IsRateLimit(err error) bool {
	var ie *IndexerError
	return errors.As(err, &ie) && ie.Kind == ErrRateLimit
}

// Reports whether the error is an auth error
func IsAuthError(err error) bool {
	var ie *IndexerError
	return errors.As(err, &ie) && ie.Kind == ErrAuth
}

// Reports whether the error is a not-found error
func IsNotFound(err error) bool {
	var ie *IndexerError
	return errors.As(err, &ie) && ie.Kind == ErrNotFound
}

// Reports whether the error is a network error
func IsNetworkError(err error) bool {
	var ie *IndexerError
	return errors.As(err, &ie) && ie.Kind == ErrNetwork
}

// ProviderFailureSummary describes a provider failure using only data that is
// safe to log and show in the UI. It deliberately never includes the error's
// message: IndexerError.Error renders URLs and response bodies, and transport
// errors can carry request details. The returned form is "<provider>: <kind>"
// with the HTTP status when one is known.
func ProviderFailureSummary(provider string, err error) string {
	provider = strings.TrimSpace(provider)
	if provider == "" {
		provider = "provider"
	}
	detail := "request failed"
	var ie *IndexerError
	switch {
	case errors.As(err, &ie) && ie.StatusCode > 0:
		detail = fmt.Sprintf("%s, status %d", ie.Kind, ie.StatusCode)
	case errors.As(err, &ie):
		detail = ie.Kind.String()
	case errors.Is(err, context.DeadlineExceeded):
		detail = "timed out"
	case errors.Is(err, context.Canceled):
		detail = "canceled"
	}
	return fmt.Sprintf("%s: %s", provider, detail)
}
