package store

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Lock takes the database-wide lock named key, waiting for any replica that holds it, and returns its release. The
// lock lives on a connection of its own: held on a pooled one, waiters could use up the pool the holder needs.
func (s *Store) Lock(ctx context.Context, key string) (release func(), err error) {
	c, err := pgx.ConnectConfig(ctx, s.pool.Config().ConnConfig)
	if err != nil {
		return nil, err
	}
	release = func() { _ = c.Close(context.Background()) } // closing the connection releases the lock
	if _, err := c.Exec(ctx, `SELECT pg_advisory_lock(hashtext($1))`, key); err != nil {
		release()
		return nil, err
	}
	return release, nil
}
