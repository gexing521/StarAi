#!/usr/bin/env bash
# Generate a 10-year self-signed macOS code-signing certificate (.p12) for
# preserving macOS TCC permissions (Accessibility / Screen Recording /
# Microphone) across StarAI updates without an Apple Developer ID account.
#
# Output files (chmod 600 inside a chmod 700 directory):
#   starai-macos-selfsign.p12         PKCS#12 bundle (legacy MAC for macOS `security import`)
#   starai-macos-selfsign.p12.base64  Single-line Base64 for GitHub Secret STARAI_MAC_SELF_SIGN_P12_BASE64
#   starai-macos-selfsign.pass        Password for GitHub Secret STARAI_MAC_SELF_SIGN_P12_PASSWORD
#   starai-macos-selfsign.cert.pem    Public X.509 certificate (for inspection)
#   starai-macos-selfsign.sha1        40-hex SHA-1 leaf fingerprint anchored in Designated Requirement

set -euo pipefail

OUT_DIR="${1:-$(cd "$(dirname "$0")/../.." && pwd)/.starai-signing}"
CERT_CN="${STARAI_MAC_SELF_SIGN_CN:-StarAI Self-Signed Code Signer}"
DAYS="${STARAI_MAC_SELF_SIGN_DAYS:-3650}"

if [[ -f "$OUT_DIR/starai-macos-selfsign.p12" && "${FORCE_REGENERATE:-0}" != "1" ]]; then
  echo "error: certificate already exists at $OUT_DIR/starai-macos-selfsign.p12" >&2
  echo "Refusing to overwrite because replacing the certificate changes TCC identity." >&2
  echo "Set FORCE_REGENERATE=1 only if you intentionally want to rotate it." >&2
  exit 1
fi

umask 077
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PASS="$(openssl rand -hex 24)"

cat > "$TMP_DIR/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_code
prompt = no

[dn]
CN = $CERT_CN
O = StarAI

[v3_code]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
EOF

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$TMP_DIR/key.pem" \
  -out "$OUT_DIR/starai-macos-selfsign.cert.pem" \
  -days "$DAYS" \
  -config "$TMP_DIR/cert.cnf" 2>/dev/null

# macOS `security import` requires PKCS#12 legacy MAC/cipher parameters under OpenSSL 3.
if openssl pkcs12 -help 2>&1 | grep -q -- "-legacy"; then
  openssl pkcs12 -export -legacy \
    -name "$CERT_CN" \
    -inkey "$TMP_DIR/key.pem" \
    -in "$OUT_DIR/starai-macos-selfsign.cert.pem" \
    -out "$OUT_DIR/starai-macos-selfsign.p12" \
    -passout "pass:$PASS"
else
  openssl pkcs12 -export \
    -name "$CERT_CN" \
    -inkey "$TMP_DIR/key.pem" \
    -in "$OUT_DIR/starai-macos-selfsign.cert.pem" \
    -out "$OUT_DIR/starai-macos-selfsign.p12" \
    -passout "pass:$PASS"
fi

printf '%s' "$PASS" > "$OUT_DIR/starai-macos-selfsign.pass"
base64 < "$OUT_DIR/starai-macos-selfsign.p12" | tr -d '\r\n' > "$OUT_DIR/starai-macos-selfsign.p12.base64"
SHA1="$(openssl x509 -in "$OUT_DIR/starai-macos-selfsign.cert.pem" -outform DER | shasum -a 1 | awk '{print $1}')"
printf '%s\n' "$SHA1" > "$OUT_DIR/starai-macos-selfsign.sha1"

chmod 600 \
  "$OUT_DIR/starai-macos-selfsign.p12" \
  "$OUT_DIR/starai-macos-selfsign.p12.base64" \
  "$OUT_DIR/starai-macos-selfsign.pass" \
  "$OUT_DIR/starai-macos-selfsign.cert.pem" \
  "$OUT_DIR/starai-macos-selfsign.sha1"

echo "Generated persistent StarAI macOS self-signed code-signing certificate:"
echo "  Directory:        $OUT_DIR"
echo "  Common Name:      $CERT_CN"
echo "  Leaf SHA-1:       $SHA1"
echo "  Validity:         $DAYS days"
