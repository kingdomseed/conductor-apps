# Release Preparation

The release workflow is manual and has two modes:

- With an empty confirmation it runs the complete offline shipcheck and uploads unsigned,
  checksummed Darwin arm64/x64 and Linux arm64/x64 candidates plus the self-contained npm
  tarball.
- Publication runs only when the caller enters the exact confirmation
  `RELEASE conductor-cloud@VERSION` and passes the protected
  `conductor-cloud-release` environment.

The `conductor-cloud-release` environment must also restrict deployment branches to
`main` only. The workflow fails before checkout when dispatched from any other ref, and
the signing and publication jobs repeat the `refs/heads/main` condition.

The protected environment must require reviewers and provide:

- `APPLE_CERTIFICATE_P12_BASE64`
- `APPLE_CERTIFICATE_PASSWORD`
- `APPLE_SIGNING_IDENTITY`
- `APPLE_NOTARY_APPLE_ID`
- `APPLE_NOTARY_PASSWORD`
- `APPLE_NOTARY_TEAM_ID`
- `NPM_TOKEN`

Darwin executables are hardened, Developer ID signed, zipped, and submitted with
`notarytool`. Apple creates notarization tickets for standalone binaries but does not
support stapling those tickets to a raw binary or ZIP, so the notarized ZIP is the release
artifact. Linux artifacts remain unsigned and all final artifacts receive SHA-256 sums.

The npm package is built in a clean staging directory. It contains one bundled Bun entry
point, declares Bun 1.3 or newer, and has no monorepo or workspace runtime dependency. The
release build installs this tarball in a temporary project and executes its version and
help commands before it can proceed. Its executable shebang disables Bun's automatic
`.env` and `bunfig.toml` loading; the fresh-install smoke proves caller-directory files
cannot become an implicit credential or configuration source.

The workflow can publish npm and create a GitHub release after protected approval. It
does not write a Homebrew tap; formula generation remains a later handoff based on the
signed release URLs and checksums.
