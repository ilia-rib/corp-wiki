#!/bin/sh
# Архивы для Windows и Linux в dist/release. Вызывается из make release после сборки интерфейса.
set -eu
cd "$(dirname "$0")/.."
version=${VERSION:-dev}
export CGO_ENABLED=0
mkdir -p dist/release
for target in linux/amd64 linux/arm64 windows/amd64; do
  os=${target%/*} arch=${target#*/}
  name="corp-wiki-$os-$arch"
  mkdir -p "dist/files/$name"
  if [ "$os" = windows ]; then exe=corp-wiki.exe; else exe=corp-wiki; fi
  GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w -X main.version=$version" -o "dist/files/$name/$exe" ./cmd/corpwiki
  if [ "$os" = windows ]; then
    sed 's/$/\r/' deploy/install.cmd > "dist/files/$name/install.cmd"
    (cd dist/files && zip -qr "../release/$name.zip" "$name")
  else
    install -m 755 deploy/install.sh "dist/files/$name/install.sh"
    tar -C dist/files -czf "dist/release/$name.tar.gz" "$name"
  fi
  echo "$name"
done
cd dist/release && sha256sum corp-wiki-* > SHA256SUMS
