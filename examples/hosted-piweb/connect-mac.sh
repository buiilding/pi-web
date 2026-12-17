#!/bin/sh
set -eu

connect_mac() {
  umask 077
  origin='__WINDIE_ORIGIN__'
  digest='__WINDIE_SHA256__'
  case "$(uname -sm)" in
    "Darwin arm64") arch=arm64; node_sha=61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6 ;;
    "Darwin x86_64") arch=x64; node_sha=58e99022c2ff89395576cc7fd4d98cea24bb68081475d5f88b801ee8729fb026 ;;
    *) echo "This connector requires macOS." >&2; exit 1 ;;
  esac

  base="$HOME/Library/Application Support/WindieOS/Connector"
  runtime="node-v22.23.2-darwin-$arch"
  app="$base/$digest"
  mkdir -p "$base"
  tmp=$(mktemp -d "$base/install.XXXXXXXX")
  trap 'rm -rf "$tmp"' EXIT

  if [ ! -x "$base/$runtime/bin/node" ]; then
    echo "Downloading the WindieOS runtime…"
    curl -fsS --retry 2 "https://nodejs.org/dist/v22.23.2/$runtime.tar.gz" -o "$tmp/node.tar.gz"
    verify_download "$tmp/node.tar.gz" "$node_sha"
    tar -xzf "$tmp/node.tar.gz" -C "$tmp"
    mv "$tmp/$runtime" "$base/"
  fi
  if [ ! -d "$app" ]; then
    echo "Downloading WindieOS Connector…"
    curl -fsS --retry 2 "$origin/connect/mac.tar.gz" -o "$tmp/app.tar.gz"
    verify_download "$tmp/app.tar.gz" "$digest"
    mkdir "$tmp/app"
    tar -xzf "$tmp/app.tar.gz" -C "$tmp/app"
    mv "$tmp/app" "$app"
  fi
  rm -rf "$tmp"
  trap - EXIT
  export PATH="$base/$runtime/bin:$PATH" WINDIE_ORIGIN="$origin"
  exec "$base/$runtime/bin/node" "$app/examples/hosted-piweb/device-client.mjs"
}

verify_download() {
  if [ "$(openssl dgst -sha256 -r "$1" | cut -d ' ' -f1)" != "$2" ]; then
    echo "Download verification failed. Run the command again." >&2
    exit 1
  fi
}

connect_mac
