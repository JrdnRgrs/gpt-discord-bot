@AGENTS.md

# Resume the v3 modernization

Read [HANDOFF.md](HANDOFF.md) before editing. It records the original goal, completed changes, verification, Portainer observations, existing private work and remaining phases. Check the current Git status against the dated checkpoint. The rewrite was uncommitted at handoff, including new files outside the tracked diff.

Start with Phase 2, clean dependency resolution and live integration testing. The offline tests passed with fakes. The installed Discord package was stale and the new lockfile was still missing. Use the local Pi Tony profile for compatibility checks. The root profile has different characters.

Keep the existing bot running during read-only checks. Use [README.md](README.md) for rollout and rollback. Update the checkpoint after each phase with what actually ran, what remains unverified and whether production changed.
