#!/bin/sh
# Writes the admin's security headers for nginx before it starts (the image runs it from
# /docker-entrypoint.d). The policy is the API's (`packages/server/src/middleware/csp.ts`),
# enforced; `packages/server/test/nginx-headers.test.ts` compares the two.
#
#   CSP_FRAME_SRC    origins the admin may frame, comma-separated; default *
#   CSP_IMG_SRC      image origins beyond 'self' data: blob:, comma-separated; default *
#   CSP_CONNECT_SRC  origins the admin may call beyond its own, comma-separated; default none
#
# The inline script hashes come from `csp.json`, which the admin build writes.
set -eu
export LC_ALL=C

manifest="${CSP_MANIFEST:-/usr/share/nginx/html/csp.json}"
out="${SECURITY_HEADERS_FILE:-/etc/nginx/snippets/security-headers.conf}"

fail() {
  echo "nginx-security-headers: $*" >&2
  exit 1
}

[ -r "$manifest" ] || fail "no CSP manifest at $manifest; the admin build writes it"
hashes=$(grep -o "'sha256-[A-Za-z0-9+/=]*'" "$manifest" | tr '\n' ' ' | sed 's/ *$//')

# An env list as CSP sources. Refuses anything that could end the directive, the header or
# the nginx string: only letters, digits, `.:/*_-`, quotes, brackets, commas and spaces.
sources() {
  eval "raw=\${$1:-}"
  if [ -z "$raw" ]; then
    printf '%s' "$2"
    return
  fi
  case "$raw" in
  *[!]A-Za-z0-9.:/*_,\ \'[-]*) fail "$1 holds a character a CSP source cannot: $raw" ;;
  esac
  printf '%s' "$raw" | tr ',' ' ' | tr -s ' ' | sed 's/^ //; s/ $//'
}

frame=$(sources CSP_FRAME_SRC '*')
img=$(sources CSP_IMG_SRC '*')
connect=$(sources CSP_CONNECT_SRC '')
# A list of only commas frames nothing, as an empty `frameSrc` does in the API.
[ -n "$frame" ] || frame="'none'"

csp="default-src 'self'"
csp="$csp; script-src 'self'${hashes:+ $hashes}"
csp="$csp; style-src 'self' 'unsafe-inline'"
csp="$csp; font-src 'self' data:"
csp="$csp; img-src 'self' data: blob:${img:+ $img}"
csp="$csp; connect-src 'self'${connect:+ $connect}"
csp="$csp; frame-src $frame"
csp="$csp; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

mkdir -p "$(dirname "$out")"
cat >"$out" <<EOF
# Written by nginx-security-headers.sh when the container starts.
add_header Content-Security-Policy "$csp" always;
add_header X-Frame-Options "DENY" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;
EOF
