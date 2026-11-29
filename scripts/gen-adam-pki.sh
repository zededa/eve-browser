#!/usr/bin/env bash
# Proper PKI for Adam (what eden does): a CA signs Adam's server, signing
# and encrypt certs; EVE gets the CA as root-certificate.pem. Run from the
# repo root inside any container with openssl, with adam/run mounted at /adam-run
# and share/eve-config at /eve-config.
set -euo pipefail
cd "$(mktemp -d)"

openssl ecparam -genkey -name prime256v1 -noout -out ca-key.pem
openssl req -new -x509 -key ca-key.pem -out ca.pem -days 730 \
  -subj "/CN=evek-root-ca" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"

gen_signed() { # name subject extfile-content
  openssl ecparam -genkey -name prime256v1 -noout -out "$1-key.pem"
  openssl req -new -key "$1-key.pem" -out "$1.csr" -subj "$2"
  printf '%b' "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA ca.pem -CAkey ca-key.pem \
    -CAcreateserial -out "$1.pem" -days 730 -extfile "$1.ext"
}

gen_signed server "/CN=adam" \
  "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:10.0.2.2,IP:127.0.0.1,DNS:localhost,DNS:adam\n"
gen_signed signing "/CN=adam-signing" \
  "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\n"
gen_signed encrypt "/CN=adam-encrypt" \
  "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyAgreement\n"

for n in server signing encrypt; do
  cp "$n.pem" "/adam-run/adam/$n.pem"
  cp "$n-key.pem" "/adam-run/adam/$n-key.pem"
done
cp ca.pem /adam-run/adam/ca.pem
cp ca.pem /eve-config/root-certificate.pem
cp ca.pem /eve-config/v2tlsbaseroot-certificates.pem
echo "PKI installed:"
openssl verify -CAfile ca.pem server.pem signing.pem encrypt.pem
