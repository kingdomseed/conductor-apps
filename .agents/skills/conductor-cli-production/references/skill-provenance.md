# Audited Skill Provenance

The generic review skills were copied into `/Users/jasonholt/.agents/skills` from
`https://github.com/cursor/plugins.git` at commit
`a29f5a8ca161b1de4ffc5484454958bebc04eaa5`. On 2026-07-12, each installed `SKILL.md`
was byte-compared with the detached source checkout at `.context/vendor/cursor-plugins`.

| Skill | Upstream path | SHA-256 |
| --- | --- | --- |
| `thermo-nuclear-review` | `thermos/skills/thermo-nuclear-review` | `5091011c4490932d40658ae958fb55b9aaca8e2bba5196860295ab945180e434` |
| `thermo-nuclear-code-quality-review` | `thermos/skills/thermo-nuclear-code-quality-review` | `7faca08b51b643b2ddd0836f92af15574444024685dcc1e677dbbb39ae8c9e8f` |
| `cli-for-agents` | `cli-for-agent/skills/cli-for-agents` | `1cddd028d24ece48cd538fc1d84e49f5922dc8d04ee88caf12666b0557575e09` |
| `verify-this` | `cursor-team-kit/skills/verify-this` | `c1c7b27c1133085bd3409c601ea12b6e6f61b4b23debcd52bc248fc01907e7de` |
| `typescript-best-practices` | `pstack/skills/typescript-best-practices` | `b6c9af16c4accbe6385eec297a0dff9327c0a2cff27ae4b3b31e79deae6631a8` |
| `principle-type-system-discipline` | `pstack/skills/principle-type-system-discipline` | `4a8aa0f02eb35acd6ea15e63184a5468eafd2c8b6b474aa3cd32b94359549cca` |
| `principle-boundary-discipline` | `pstack/skills/principle-boundary-discipline` | `82ef34cd29b9fb478bd810edc9a4623d232d6d19289a1390ea1bbd1bab952b36` |

Re-audit before changing the pinned revision. Do not copy these generic skills into this
repository or depend on a revisioned editor cache. The repository tracks only the
Conductor-specific production process and the existing isomorphic simplification skill.

Printing Press process references were inspected at commit
`cdf7f4cde83353de2d9389b5b2253e57204ebb9a`. This adaptation retains its separate
mechanical, runtime, semantic, and refinement gates; it deliberately excludes its Go and
Cobra source scanners, generator, MCP parity, local store, and comparative scorecard.
