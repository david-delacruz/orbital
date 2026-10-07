#!/usr/bin/env bash
# fetch_verified <url> <sha256> <out>: download a manifest and keep it only when its sha256 matches the pin.
# Fails closed: a malformed pin, a failed download or a digest mismatch leaves no file at <out> and returns non-zero,
# so the caller never applies an unverified manifest. Pin an exact upstream commit in the URL and its digest here;
# a tag can be moved, a commit and a digest cannot.
fetch_verified() {
  local url=$1 want=$2 out=$3 tmp got
  case "$want" in
    *[!0-9a-f]* | "") echo "fetch_verified: the sha256 pin must be 64 lowercase hex characters" >&2; return 2 ;;
  esac
  [ "${#want}" -eq 64 ] || { echo "fetch_verified: the sha256 pin must be 64 lowercase hex characters" >&2; return 2; }
  tmp=$(mktemp "${out}.XXXXXX") || return 1
  if ! curl -fsSL --retry 2 -o "$tmp" "$url"; then
    rm -f "$tmp"
    echo "fetch_verified: download failed: $url" >&2
    return 1
  fi
  got=$(shasum -a 256 "$tmp" | cut -d' ' -f1)
  if [ "$got" != "$want" ]; then
    rm -f "$tmp"
    echo "fetch_verified: sha256 mismatch for $url (expected $want, got $got)" >&2
    return 1
  fi
  mv "$tmp" "$out"
}
