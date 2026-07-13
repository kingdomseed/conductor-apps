#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: sign-and-notarize-darwin.sh <unsigned-directory> <output-directory>" >&2
  exit 2
fi

required_variables=(
  APPLE_CERTIFICATE_P12_BASE64
  APPLE_CERTIFICATE_PASSWORD
  APPLE_SIGNING_IDENTITY
  APPLE_NOTARY_APPLE_ID
  APPLE_NOTARY_PASSWORD
  APPLE_NOTARY_TEAM_ID
)
for variable in "${required_variables[@]}"; do
  if [[ -z "${!variable:-}" ]]; then
    echo "missing protected release secret: ${variable}" >&2
    exit 10
  fi
done

input_directory=$1
output_directory=$2
script_directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
signing_temp_directory=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/conductor-cloud-signing.XXXXXX")
chmod 700 "${signing_temp_directory}"
certificate_path="${signing_temp_directory}/certificate.p12"
keychain_path="${signing_temp_directory}/signing.keychain-db"
keychain_password=$(openssl rand -hex 24)

cleanup() {
  security delete-keychain "${keychain_path}" >/dev/null 2>&1 || true
  rm -rf "${signing_temp_directory}"
}
trap cleanup EXIT

mkdir -p "${output_directory}"
printf '%s' "${APPLE_CERTIFICATE_P12_BASE64}" | /usr/bin/base64 -D >"${certificate_path}"
security create-keychain -p "${keychain_password}" "${keychain_path}"
security unlock-keychain -p "${keychain_password}" "${keychain_path}"
security set-keychain-settings -lut 21600 "${keychain_path}"
security import "${certificate_path}" \
  -k "${keychain_path}" \
  -P "${APPLE_CERTIFICATE_PASSWORD}" \
  -T /usr/bin/codesign
security set-key-partition-list \
  -S apple-tool:,apple:,codesign: \
  -s \
  -k "${keychain_password}" \
  "${keychain_path}" >/dev/null

for architecture in arm64 x64; do
  name="conductor-cloud-darwin-${architecture}"
  source_path="${input_directory}/${name}"
  signed_path="${output_directory}/${name}"
  archive_path="${output_directory}/${name}.zip"
  if [[ ! -f "${source_path}" ]]; then
    echo "missing unsigned artifact: ${source_path}" >&2
    exit 3
  fi

  /usr/bin/install -m 0755 "${source_path}" "${signed_path}"
  codesign \
    --deep \
    --force \
    --options runtime \
    --timestamp \
    --keychain "${keychain_path}" \
    --sign "${APPLE_SIGNING_IDENTITY}" \
    --entitlements "${script_directory}/bun.entitlements.plist" \
    "${signed_path}"
  codesign --verify --deep --strict --verbose=2 "${signed_path}"
  ditto -c -k --keepParent "${signed_path}" "${archive_path}"
  xcrun notarytool submit "${archive_path}" \
    --apple-id "${APPLE_NOTARY_APPLE_ID}" \
    --password "${APPLE_NOTARY_PASSWORD}" \
    --team-id "${APPLE_NOTARY_TEAM_ID}" \
    --wait
  spctl --assess --type execute --verbose=2 "${signed_path}"
  rm -f "${signed_path}"
done

echo "Signed and notarized Darwin archives are in ${output_directory}."
