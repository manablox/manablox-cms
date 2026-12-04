#!/bin/sh
# Starts the admin image and checks the security headers on what nginx serves itself.
# Usage: docker/check-admin-headers.sh <image>. Removes the container it starts.
set -eu

image="${1:?usage: check-admin-headers.sh <image>}"
name="manablox-admin-headers-$$"
port="${CHECK_PORT:-18080}"

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

fail() {
  echo "check-admin-headers: $*" >&2
  docker logs "$name" >&2 2>&1 || true
  exit 1
}

# The upstream is only resolved, never called; an address keeps nginx from looking up `api`.
docker run -d --name "$name" -p "127.0.0.1:$port:80" \
  -e MANAGEMENT_API_URL=http://127.0.0.1:3000 \
  -e CSP_FRAME_SRC=https://site.example \
  "$image" >/dev/null

for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "http://127.0.0.1:$port/" 2>/dev/null && break
  sleep 1
done

asset=$(curl -fsS "http://127.0.0.1:$port/" | grep -o '/assets/[^"]*\.js' | head -n 1)
[ -n "$asset" ] || fail "the admin page names no script"

for path in / /some/admin/route "$asset"; do
  headers=$(curl -fsSI "http://127.0.0.1:$port$path" | tr -d '\r') || fail "GET $path failed"
  echo "$headers" | grep -qi "^content-security-policy: .*script-src 'self' 'sha256-" ||
    fail "$path: no enforced CSP with script hashes"
  echo "$headers" | grep -qi "^content-security-policy: .*frame-src https://site.example;" ||
    fail "$path: CSP_FRAME_SRC not applied"
  echo "$headers" | grep -qi "^content-security-policy: .*frame-ancestors 'none'" ||
    fail "$path: no frame-ancestors"
  echo "$headers" | grep -qi '^x-frame-options: DENY' || fail "$path: no X-Frame-Options"
  echo "$headers" | grep -qi '^x-content-type-options: nosniff' || fail "$path: no nosniff"
  echo "$headers" | grep -qi '^referrer-policy: strict-origin-when-cross-origin' ||
    fail "$path: no Referrer-Policy"
  echo "$headers" | grep -qi '^permissions-policy: ' || fail "$path: no Permissions-Policy"
  if echo "$headers" | grep -qi '^server: nginx/'; then fail "$path: nginx shows its version"; fi
  echo "ok $path"
done

# A source that could break out of the header stops the container.
bad="$name-bad"
docker run -d --name "$bad" -e MANAGEMENT_API_URL=http://127.0.0.1:3000 \
  -e 'CSP_FRAME_SRC=https://x.example; script-src *' "$image" >/dev/null
sleep 3
running=$(docker inspect -f '{{.State.Running}}' "$bad" 2>/dev/null || echo false)
docker rm -f "$bad" >/dev/null 2>&1 || true
[ "$running" = false ] || fail "a CSP_FRAME_SRC with ';' did not stop the container"
echo "ok bad CSP_FRAME_SRC refused"
