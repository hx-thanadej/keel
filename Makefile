.PHONY: dev api web test lint build image

# gofmt from the active toolchain (GOTOOLCHAIN may differ from the gofmt on PATH).
GOFMT := $(shell go env GOROOT)/bin/gofmt
GOLANGCI_LINT := github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0 # keep in sync with ci.yml

# Run API and portal together (Ctrl-C stops both).
dev:
	@trap 'kill 0' INT TERM; $(MAKE) api & $(MAKE) web & wait

api:
	go run ./cmd/keel-api

web:
	cd web && pnpm install --frozen-lockfile && pnpm dev

# The database tests must run: without them `go test` passes having skipped most of the suite.
# `docker compose up -d postgres` provides the default database.
KEEL_TEST_DATABASE_URL ?= postgres://postgres:postgres@localhost:5432/postgres

test:
	KEEL_TEST_DATABASE_URL=$(KEEL_TEST_DATABASE_URL) KEEL_REQUIRE_DB=1 go test -race ./...
	cd web && pnpm test

lint:
	go vet ./...
	go run $(GOLANGCI_LINT) run
	test -z "$$($(GOFMT) -l .)"
	cd web && pnpm lint

build:
	go build ./...
	cd web && pnpm build

image:
	docker build -t keel-api:dev .
