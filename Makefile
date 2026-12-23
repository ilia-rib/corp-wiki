VERSION ?= $(shell git describe --tags --always --dirty)
export VERSION
export CGO_ENABLED = 0

# Программа для этого компьютера: dist/corp-wiki
build: web
	go build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o dist/corp-wiki ./cmd/corpwiki

web:
	cd web && npm ci --no-audit --no-fund && npm run build

test:
	go vet ./...
	go test ./...

# Сквозная проверка в браузере, нужен Playwright: npm install -g playwright
e2e: build
	NODE_PATH=$$(npm root -g) node e2e/scenario.mjs dist/corp-wiki

# Архивы для Windows и Linux в dist/release
release: web
	sh deploy/release.sh

.PHONY: build web test e2e release
