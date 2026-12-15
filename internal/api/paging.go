package api

import (
	"errors"
	"net/url"
	"strconv"

	"github.com/hx-thanadej/keel/internal/catalog"
)

// maxPage is the most rows one list response carries. A caller that sends no limit gets this many, as lists
// always did; what changed is that the response says how many there really are and lets the caller page on.
const maxPage = 200

// pageParams reads limit and offset. An absent limit is max, one above max is served as max (and the response
// says so), and anything that is not a whole number in range is the caller's mistake.
func pageParams(q url.Values, max int) (limit, offset int, err error) {
	limit = max
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			return 0, 0, errors.Join(catalog.ErrInvalid, errors.New("limit must be a positive number"))
		}
		limit = min(n, max)
	}
	if v := q.Get("offset"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return 0, 0, errors.Join(catalog.ErrInvalid, errors.New("offset must be zero or more"))
		}
		offset = n
	}
	return limit, offset, nil
}
