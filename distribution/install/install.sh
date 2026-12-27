#!/bin/sh
# Datacube installer for macOS and Linux (F4, DAT-193 Installer). Usage:
#
#   curl -fsSL https://datacube.hypercubelabs.xyz/install.sh | bash
#
# Install only the `datacube` command (the CLI in single file and a Node 24 of it alone) into ~/.datacube. The Datacube itself is downloaded
# later when you run `datacube` with the first guided run. Nothing is installed outside ~/.datacube, without sudo.
#
# Variables: DATACUBE_ROOT (default ~/.datacube), DATACUBE_RELEASES_URL (server HTTPS or github:dono/repo),
# DATACUBE_RELEASES_TOKEN (only in GitHub mode), DATACUBE_NO_MODIFY_PATH=1 to preserve the shell profile.
set -eu

NODE_VERSION=24.24.0
ROOT=${DATACUBE_ROOT:-$HOME/.datacube}
SOURCE=${DATACUBE_RELEASES_URL:-https://datacube.hypercubelabs.xyz/releases}
TOKEN=${DATACUBE_RELEASES_TOKEN:-}

say() { printf '%s\n' "$*"; }
fail() { printf '\nDatacube could not be installed: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "this computer needs the $1 command."; }
need curl
need tar
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "this script is for macOS and Linux. On Windows, use: irm https://datacube.hypercubelabs.xyz/install.ps1 | iex" ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) fail "unsupported processor: $(uname -m)" ;;
esac

say "Setting up Datacube..."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# --- access key (private versions) ----------------------------------------------------------------------------------------
case $SOURCE in
  github:*)
    printf '%s' "$SOURCE" | grep -Eq '^github:[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$' || fail "invalid GitHub repository"
    if [ -z "$TOKEN" ]; then
      # No terminal (CI, script): there is nowhere to ask.
      ( exec </dev/tty ) 2>/dev/null || fail "Set DATACUBE_RELEASES_TOKEN with your access key."
      say ""
      say "Enter the access key for the configured GitHub repository."
      printf 'Access key: ' >/dev/tty
      stty -echo </dev/tty 2>/dev/null || true
      IFS= read -r TOKEN </dev/tty || true
      stty echo </dev/tty 2>/dev/null || true
      printf '\n' >/dev/tty
      [ -n "$TOKEN" ] || fail "no access key."
    fi
    ;;
esac

# Download a Release file (github:dono/repo, with key) or a common address.
fetch_asset() {
  name=$1; out=$2
  case $SOURCE in
    github:*)
      repo=${SOURCE#github:}
      if [ ! -f "$tmp/release.json" ]; then
        curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$repo/releases/latest" -o "$tmp/release.json" \
          || fail "the access key did not work (or there is no internet). Check it and try again."
      fi
      # In GitHub's JSON, each file brings "url" (from the API, download with the key) and then "name": it would stop both.
      api=$(tr ',{' '\n\n' < "$tmp/release.json" | awk -v n="$name" '
        /"url":[[:space:]]*"https:\/\/api\.github\.com\/repos\/[^"]*\/releases\/assets\/[0-9]+"/ { u=$0; sub(/.*"url":[[:space:]]*"/, "", u); sub(/".*/, "", u); cur=u; next }
        /"name":/ && cur != "" { v=$0; sub(/.*"name":[[:space:]]*"/, "", v); sub(/".*/, "", v); if (v == n) { print cur; exit } cur="" }')
      [ -n "$api" ] || fail "the latest release has no $name."
      curl -fsSL -H "Authorization: Bearer $TOKEN" -H 'Accept: application/octet-stream' "$api" -o "$out" || fail "could not download $name."
      ;;
    *) curl -fsSL "${SOURCE%/}/$name" -o "$out" || fail "could not download $name from $SOURCE." ;;
  esac
}

# --- CLI ---------------------------------------------------------------------------------------------------------
fetch_asset manifest.json "$tmp/manifest.json"
cli_file=$(tr -d '\n' < "$tmp/manifest.json" | sed -n 's/.*"cli"[[:space:]]*:[[:space:]]*{[^}]*"file"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
cli_sha=$(tr -d '\n' < "$tmp/manifest.json" | sed -n 's/.*"cli"[[:space:]]*:[[:space:]]*{[^}]*"sha256"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{64\}\)".*/\1/p')
cli_version=$(tr -d '\n' < "$tmp/manifest.json" | sed -n 's/.*"cli"[[:space:]]*:[[:space:]]*{[^}]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
[ -n "$cli_file" ] && [ -n "$cli_sha" ] || fail "the release manifest has no CLI."
fetch_asset "$cli_file" "$tmp/datacube.mjs"
[ "$(sha256 "$tmp/datacube.mjs")" = "$cli_sha" ] || fail "the downloaded CLI is damaged (checksum mismatch). Try again."

# --- Node 24 of the CLI (nodejs.org, conferred by the official SHASUMS256) -------------------------------------------------
node_dir="$ROOT/runtime/node-v$NODE_VERSION"
if [ ! -x "$node_dir/bin/node" ]; then
  archive="node-v$NODE_VERSION-$os-$arch.tar.gz"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || fail "could not reach nodejs.org."
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$archive" -o "$tmp/$archive" || fail "could not download Node.js $NODE_VERSION."
  expected=$(awk -v f="$archive" '$2==f {print $1}' "$tmp/SHASUMS256.txt")
  [ -n "$expected" ] && [ "$(sha256 "$tmp/$archive")" = "$expected" ] || fail "the Node.js download is damaged (checksum mismatch)."
  mkdir -p "$ROOT/runtime"
  rm -rf "$node_dir.part"; mkdir -p "$node_dir.part"
  tar -xzf "$tmp/$archive" -C "$node_dir.part" --strip-components=1
  rm -rf "$node_dir"; mv "$node_dir.part" "$node_dir"
fi
ln -sfn "node-v$NODE_VERSION" "$ROOT/runtime/node"

mkdir -p "$ROOT/cli" "$ROOT/bin"
mv -f "$tmp/datacube.mjs" "$ROOT/cli/datacube.mjs"
cat > "$ROOT/bin/datacube" <<LAUNCHER
#!/bin/sh
exec "$ROOT/runtime/node/bin/node" "$ROOT/cli/datacube.mjs" "\$@"
LAUNCHER
chmod 0755 "$ROOT/bin/datacube"

if [ -n "$TOKEN" ] && [ -z "${DATACUBE_RELEASES_TOKEN:-}" ]; then
  umask 077
  printf '%s' "$TOKEN" | grep -Eq '^[A-Za-z0-9_]+$' || fail "invalid GitHub token"
  printf '{"source":"%s","releasesToken":"%s"}\n' "$SOURCE" "$TOKEN" > "$ROOT/credentials.json"
  chmod 0600 "$ROOT/credentials.json"
fi

# --- PATH ----------------------------------------------------------------------------------------------------------
on_path=0
case ":$PATH:" in *":$ROOT/bin:"*) on_path=1 ;; esac
if [ "$on_path" = 0 ] && [ "${DATACUBE_NO_MODIFY_PATH:-0}" != 1 ]; then
  line="export PATH=\"$ROOT/bin:\$PATH\""
  case "${SHELL:-}" in
    */zsh) rc="$HOME/.zshrc" ;;
    */bash) if [ "$os" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
    *) rc="$HOME/.profile" ;;
  esac
  grep -qsF "$ROOT/bin" "$rc" || printf '\n# Datacube\n%s\n' "$line" >> "$rc"
fi

say ""
say "✔ Datacube CLI successfully installed!"
say ""
say "  Version:  ${cli_version:-?}"
say "  Location: $ROOT/bin/datacube"
say ""
if [ "$on_path" = 1 ]; then say "  Next: run datacube"; else say "  Next: open a new terminal and run datacube"; fi
say ""
