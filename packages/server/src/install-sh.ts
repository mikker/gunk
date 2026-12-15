// GET /install.sh: the CLI installer, with this server's public origin baked in.
//
//   curl -fsSL https://gunk.work/install.sh | bash
//
// The script is String.raw, so backslashes reach the shell as written; it
// avoids "${…}" (no `set -u`, plain $VAR) so nothing in it is a JS substitution.
// __ORIGIN__ is replaced with the origin, which URL parsing has already
// limited to scheme, host and port: no quotes or spaces.

const SCRIPT = String.raw`#!/bin/sh
# Installs the gunk CLI from __ORIGIN__:
#
#   curl -fsSL __ORIGIN__/install.sh | bash
#
# GUNK_INSTALL_DIR  where to put gunk (default: ~/.local/bin)
# GUNK_VERSION      a version to install instead of the latest, e.g. 0.1.0
#
# It fetches __ORIGIN__/cli/latest.json, downloads the binary for this OS and
# CPU, checks its sha256 and moves it into place. No sudo. The work happens in
# main(), called on the last line, so a download cut short runs nothing.

set -e

GUNK_ORIGIN='__ORIGIN__'

say() { printf '%s\n' "$*"; }
die() {
  printf 'gunk install: %s\n' "$*" >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }

# fetch URL FILE
fetch() {
  if has curl; then
    curl -fsSL --retry 2 -o "$2" "$1" || die "download failed: $1"
  elif has wget; then
    wget -q -O "$2" "$1" || die "download failed: $1"
  else
    die "needs curl or wget"
  fi
  # A successful download must leave a nonempty manifest or binary.
  [ -s "$2" ] || die "download failed: $1"
}

# Prints <os>-<arch>, as the release names them.
platform() {
  os=$(uname -s)
  arch=$(uname -m)
  case "$os" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) die "unsupported OS: $os (gunk is built for macOS and Linux)" ;;
  esac
  case "$arch" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) die "unsupported CPU: $arch (gunk is built for x86_64 and arm64)" ;;
  esac
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
    arch=arm64 # an x86_64 shell under Rosetta on Apple silicon: install the native build
  fi
  if [ "$os" = linux ] && { [ -e /etc/alpine-release ] || ls /lib/ld-musl-* >/dev/null 2>&1; }; then
    die "unsupported libc: musl (gunk is built for glibc Linux)"
  fi
  say "$os-$arch"
}

# sha256 FILE
sha256() {
  if has sha256sum; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

# field JSON NAME: a string or number field of flattened JSON without nested braces.
field() {
  printf '%s' "$1" | sed -n 's/.*"'"$2"'":"\{0,1\}\([^",}]*\).*/\1/p'
}

main() {
  plat=$(platform) || exit 1
  has sha256sum || has shasum || die "needs sha256sum or shasum to check the download"

  dir=$GUNK_INSTALL_DIR
  if [ -z "$dir" ]; then
    [ -n "$HOME" ] || die "HOME is not set: set GUNK_INSTALL_DIR"
    dir=$HOME/.local/bin
  fi

  manifest_url=$GUNK_ORIGIN/cli/latest.json
  if [ -n "$GUNK_VERSION" ]; then
    want=$(printf '%s' "$GUNK_VERSION" | sed 's/^v//')
    case "$want" in
      '' | *[!0-9A-Za-z.-]*) die "bad GUNK_VERSION: $GUNK_VERSION" ;;
    esac
    manifest_url=$GUNK_ORIGIN/cli/$want/manifest.json
  fi

  tmp=$(mktemp -d 2>/dev/null || mktemp -d -t gunk)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' HUP INT TERM

  fetch "$manifest_url" "$tmp/manifest.json"
  flat=$(tr -d ' \t\r\n' <"$tmp/manifest.json")
  version=$(field "$flat" version)
  case "$version" in
    '' | *[!0-9A-Za-z.-]*) die "bad release manifest at $manifest_url" ;;
  esac
  entry=$(printf '%s' "$flat" | sed -n 's/.*"'"$plat"'":{\([^}]*\)}.*/\1/p')
  [ -n "$entry" ] || die "release $version has no build for $plat"
  want_sha=$(field "$entry" sha256)
  [ "$(printf '%s' "$want_sha" | wc -c | tr -d ' ')" = 64 ] || die "bad release manifest: no sha256 for $plat"

  say "Downloading gunk $version for $plat..."
  fetch "$GUNK_ORIGIN/cli/$version/gunk-$plat" "$tmp/gunk"
  got_sha=$(sha256 "$tmp/gunk")
  [ "$got_sha" = "$want_sha" ] || die "checksum mismatch for gunk-$plat: expected $want_sha, got $got_sha"

  mkdir -p "$dir" || die "can't create $dir"
  [ ! -d "$dir/gunk" ] || die "$dir/gunk is a directory"
  part="$dir/.gunk.install.$$"
  if ! { cp "$tmp/gunk" "$part" && chmod 755 "$part" && mv -f "$part" "$dir/gunk"; }; then
    rm -f "$part"
    die "can't write $dir/gunk (set GUNK_INSTALL_DIR to a folder you own)"
  fi
  say "Installed gunk $version to $dir/gunk"

  case ":$PATH:" in
    *":$dir:"*)
      found=$(command -v gunk 2>/dev/null || true)
      if [ -n "$found" ] && [ "$found" != "$dir/gunk" ]; then
        say ""
        say "Note: $found comes first on your PATH, so 'gunk' runs that one."
      fi
      ;;
    *)
      case "$(basename "$SHELL" 2>/dev/null)" in
        zsh) rc=.zshrc ;;
        bash) rc=.bashrc ;;
        *) rc=.profile ;;
      esac
      say ""
      say "$dir is not on your PATH. Add it with:"
      say "  echo 'export PATH=\"$dir:\$PATH\"' >> ~/$rc"
      ;;
  esac

  say ""
  say "Next:"
  say "  gunk login $GUNK_ORIGIN"
  say "  gunk help"
  say "Update later with: gunk update"
}

main "$@"
`;

/** The installer for `origin` (e.g. "https://gunk.work"). */
export function installScript(origin: string): string {
  return SCRIPT.split("__ORIGIN__").join(origin);
}
