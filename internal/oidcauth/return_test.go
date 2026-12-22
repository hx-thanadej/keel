package oidcauth

import "testing"

func TestSafeReturnStaysOnThisSite(t *testing.T) {
	for in, want := range map[string]string{
		"/costs?x=1": "/costs?x=1", "": "/", "https://evil.example/": "/", "//evil.example/": "/", "/\\evil.example": "/",
		// Browsers drop tabs and line breaks from a URL, which turns these into "//evil.example".
		"/\t/evil.example": "/", "/\n/evil.example": "/", "/\r/evil.example": "/",
	} {
		if got := safeReturn(in); got != want {
			t.Errorf("safeReturn(%q) = %q, want %q", in, got, want)
		}
	}
}
