# Working on this bot

For the ongoing v3 rewrite, read [HANDOFF.md](HANDOFF.md) first. Compare its dated checkpoint with the current worktree, including untracked files. Keep the verification results, deployment status and next steps current as each phase finishes.

- Use Node 24.17+ and CommonJS. Run `npm test` or `node --test "tests/*.test.js"`. The singular test directory contains private experiments. Avoid bare test discovery.
- index.js wires Discord events and scopes incoming traffic. src/chat.js owns channels, reply IDs and queues. src/state.js owns guild controls and process-wide usage. src/commands.js is the shared registration and dispatch list. src/discord.js handles registration, src/ai.js handles Responses and images, and src/speech.js handles Realtime.
- Keep import paths free of login and registration side effects. Test against injected HTTP and WebSocket fakes. Preserve per-channel, per-character isolation, reset invalidation and mention suppression.
- For config changes update src/config.js, .env.example, README and tests together. Preserve single-line quoted legacy prompts. Check sample and legacy profiles without printing credentials or character text.
- Keep .env, pi/, envs/, training/, test/ and private JSON out of commits and build contexts. Never include raw provider errors in logs.
- `npm run check` is offline. `npm run doctor` makes read-only metadata calls. `npm run deploy` replaces Discord commands. Starting a second gateway can duplicate replies. Pushing master can publish the production image. Keep these operations separate.
- TinyMansell uses a Git-backed Portainer stack, one profile mounted at /app/.env and a GHCR ARM64 image. Verify Compose with PROJECT_PATH and ENV_NAME set. See README for deployment and rollback.
