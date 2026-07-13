# Offline Shipcheck

Run the repository's `cli:shipcheck` command from the worktree root. It is one umbrella
with this fixed order:

1. verify Bun and the frozen dependency graph; fail on high or critical advisories;
2. run the complete typecheck, test suite, and non-writing Biome check;
3. build the package bundle and all four release targets;
4. smoke-test version, recursive help, the package tarball, and host binaries;
5. compare the live OpenAPI operation inventory with the typed registry;
6. verify help, human output, JSON, errors, exit codes, and dry-run goldens unchanged;
7. execute every leaf command against the stateful fake hosted API;
8. exercise auth, not-found, conflict, rate-limit, server, timeout, transport, malformed
   response, schema drift, retry, interruption, redaction, and no-TTY behavior;
9. execute every documented example that is designated offline-safe;
10. scan tracked files, package output, binaries, and current proofs for secrets.

The umbrella stops after a failed leg, records only status and duration, and exits
nonzero. It never runs a formatter, updates fixtures, modifies source, or captures raw
command output in proofs.

Generated files may be written only to ignored `dist/`, package-manager caches, or the
current `.context/conductor-cloud-quality/` proof directory. A passing golden only proves
captured behavior did not drift; it does not prove coverage is complete.
