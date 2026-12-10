#!/bin/sh
# Creates a private CA and a server certificate for the `db` host so the API connects with
# DB_TLS_MODE=verify-full. Run once; output goes to deploy/secrets/ (git-ignored). Renew: --reissue.
set -eu
out="$(cd "$(dirname "$0")" && pwd)/secrets"
umask 077
mkdir -p "$out"
# --reissue: keep the CA, issue a new server key and certificate (needs db-ca.key back on the host).
reissue=false
[ "${1:-}" = "--reissue" ] && reissue=true
if $reissue; then
  [ -e "$out/db-ca.key" ] && [ -e "$out/db-ca.crt" ] || { echo "--reissue needs db-ca.key and db-ca.crt in $out" >&2; exit 1; }
  rm -f "$out/db-server.key" "$out/db-server.crt"
elif [ -e "$out/db-ca.key" ] || [ -e "$out/db-server.key" ] || [ -e "$out/db-ca.crt" ]; then
  echo "Certificates already exist in $out. Use --reissue to renew the server certificate." >&2
  exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cat > "$work/ca.cnf" <<'EOF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = Whispr database CA
[ext]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
EOF
cat > "$work/server.ext" <<'EOF'
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:db
authorityKeyIdentifier = keyid
EOF

if ! $reissue; then
  openssl ecparam -name prime256v1 -genkey -noout -out "$out/db-ca.key"
  openssl req -x509 -new -key "$out/db-ca.key" -config "$work/ca.cnf" -days 3650 -sha256 -out "$out/db-ca.crt"
fi
openssl ecparam -name prime256v1 -genkey -noout -out "$out/db-server.key"
openssl req -new -key "$out/db-server.key" -subj "/CN=db" -out "$work/server.csr"
openssl x509 -req -in "$work/server.csr" -CA "$out/db-ca.crt" -CAkey "$out/db-ca.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days 825 -sha256 -extfile "$work/server.ext" -out "$out/db-server.crt"

# Certificates are public and must be readable by the container users; keys stay owner-only.
chmod 644 "$out/db-ca.crt" "$out/db-server.crt"
openssl verify -CAfile "$out/db-ca.crt" "$out/db-server.crt"
echo "Wrote $out. The server certificate expires in 825 days: renew with --reissue (then restart db)."
echo "Keep db-ca.key offline between renewals."
