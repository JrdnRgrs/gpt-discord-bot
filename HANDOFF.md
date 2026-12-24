# v3 modernization handoff

**Checkpoint · 2026-12-23, evening** — Dependencies, both container images, the new credentials and live generation check out. Ready to commit and deploy, pending Jordan's go-ahead. Production still runs the old bot process, started with the dead OpenAI key. No v3 commit, push, command registration, gateway login or deployment has taken place.

## Start here

1. Check `git status --short --branch -uall` and `git log -1 --oneline`. At handoff, master and origin/master were at `97167cc` and the rewrite lived in this working tree. A clean clone of that commit lacks v3. Review untracked files as well as the diff.
2. Read [AGENTS.md](AGENTS.md) for code boundaries and [README.md](README.md) for config, commands and rollout. Preserve the existing local profiles and unrelated work described below.
3. Resume at **Phase 3**, deployment, then finish the live Discord checks in Phase 2. The most important unknown is whether v3 answers a real Discord message to Tony.

## What Jordan wants to keep

This is a group-chat bot with a cast of recurring characters. Anyone in the channel can address one by name or reply to its last message. The fun is having recognizable characters who can stay in a conversation without requiring slash commands for every turn. Keep the Raspberry Pi and Portainer setup practical. Jordan is open to replacing old implementation choices and prefers independent progress between meaningful product decisions.

The previous chat path already supplied a system prompt per personality. There were separate training experiments. We found no active retrieval requirement. The current design uses character instructions plus recent turns. Revisit embeddings or fine-tuning only if concrete examples expose a gap that prompts and bounded history cannot solve.

## Phase 1 · Implemented locally

| Area | What changed and why |
| --- | --- |
| Discord | Explicit gateway wiring and a shared list of 13 slash commands replace directory scanning. Command registration uses REST separately from login. Hot reload was retired. |
| Conversations | First whole name wins. Reply IDs replace matching by message text, including split and embedded replies. History is shared within one channel and character. Queues preserve turn order. Reset invalidates old pending turns. Generated mentions are suppressed. |
| OpenAI | Native fetch calls Responses with instructions, recent turns and optional images. Only a marker for prior images is retained. Current default is `gpt-6-luna`. The API request sets `store: false`. |
| Controls | Guild-specific pause and temporary characters. Only explicit admin IDs bypass limits. Non-admin chat shares one window across servers. Usage includes input and output. The last request can overshoot. Restart clears all state. |
| Media | Realtime narration via ws produces an in-memory WAV, replacing TikTok cookies and FFmpeg. Image generation is opt-in. Both are admin-only and separately billed. Speech may deviate from the supplied text. |
| Configuration | Keep the old profile or export just the characters to JSON. The legacy quote handling in src/config.js matters. Native env parsing alone truncated one 3,304-character prompt to 1,332 characters. |
| Packaging | Node 24.17+, CommonJS, non-root container, restricted build context, ARM64 and AMD64 workflow. The old third-party GPT PR reviewer workflow was removed. CI is configured to test and reuse one lockfile for the image. No CI run was observed. |

These are implementation choices to evaluate during testing. In particular, the legacy Pi profile's zero limits now mean 20,000 shared user tokens per hour. Admin operations and media require ADMIN_IDS or its legacy alias. The original TikTok voices are gone. Review those changes with Jordan if the behavior gets in the way.

## Evidence and limits

- **Rechecked December 23** — 39 offline tests passed on Node 24.24.0. Compose validated with the Tony mount and the local Pi profile loaded seven characters. The first pass also ran the tests on Node 26. The HTTP, WebSocket and Discord tests use fakes.
- **Profiles** — Six local profiles loaded in the first pass. The local Pi copy of Tony exported and reloaded all seven characters unchanged. Existing files were preserved. The root .env loads two characters, and envs/tony.env loads six. Use pi/tony.env for the closest local match. The live host file has not been compared byte for byte.
- **Portainer observation, December 22** — The Git stack `gpt-discord-bot` tracked master at `97167cc`. One container was running the GHCR latest tag with `/home/dartmouth/gpt-discord-bot/tony.env` bound to `/app/.env`. Logs showed a Discord login after restart. They did not establish a successful OpenAI response or explain the reported failure. Recheck before rollout.
- **Root cause, December 23** — The Pi and local Tony profiles had identical values and their OpenAI key was revoked or invalid. Jordan supplied a new key. After Jordan added $10 of credit, live Tony chat with follow-up recall, image input and speech all passed through the v3 code. The new key is in both the local and Pi tony.env, each with a `.pre-v3-20261223.bak` backup alongside.
- **Model cost** — gpt-6-luna was the cheapest suitable model on OpenAI's pricing page on December 23, at $0.10 input and $0.50 output per million tokens. Keep it.
- **Shell override trap** — Jordan's Windows shell exports its own OPENAI_API_KEY, which overrides profile files. Unset it for local checks (`env -u OPENAI_API_KEY` in Bash) or doctor tests the wrong key.
- **Dependencies** — package-lock.json is generated, with 0 audit findings and no native packages. A clean npm ci ran in a disposable copy. The repo's node_modules is still the stale v2 install.
- **Containers** — Final amd64 and arm64 images built with local Docker. The Dockerfile now installs dependencies on the build platform because npm under ARM64 emulation was very slow. All 39 tests passed on Node 24.24.0 in both, arm64 natively on the Pi. Config check and imports passed read-only as UID 1000. Doctor passed on amd64 with the new key.
- **On the Pi** — SSH works. `gpt-discord-bot:v3-arm64` is loaded but not running. The v2 image is also tagged `ghcr.io/jrdnrgrs/gpt-discord-bot:v2-rollback`.
- **Still unverified** — V3 gateway login, Discord image attachments, speech fidelity, slash commands, a CI run, GHCR publishing with GITHUB_TOKEN, and whether Portainer polls the Git repo for updates.

## Phase 2 · Integration testing next

Run from the repository root. The Windows PowerShell profile previously changed the working directory and the default nvm shim had no active version. Check `Get-Location`, `where.exe node`, `node --version` and `npm --version` first. A profile-free PowerShell 7 session and an explicit Node installation worked for offline tests.

Offline baseline in PowerShell 7, using the local Pi copy when available:

```powershell
$env:BOT_ENV_FILE = 'pi/tony.env'
node --test "tests/*.test.js"
node index.js --check
$env:PROJECT_PATH = '/home/dartmouth/gpt-discord-bot'
$env:ENV_NAME = 'tony'
docker compose --env-file NUL config --quiet
```

On a host with network access, confirm the pinned versions resolve. Generate and review package-lock.json if missing. Use a disposable working copy for npm ci if you need to preserve the existing node_modules.

```powershell
npm install --package-lock-only --ignore-scripts
npm ci --ignore-scripts
npm ls --depth=0
npm test
node -e "require('discord.js'); require('ws'); require('./index')"
npm run doctor
```

Include the verified lockfile with the rewrite. Doctor only reads Discord application and OpenAI chat model metadata. Check the intended profile and application before any registration. For a live gateway test use a separate test bot and guild, or coordinate a single-instance cutover. GUILD_ID alone does not prevent a second instance using the same token. Clear BOT_ENV_FILE when switching profiles.

| Live check | Expected result |
| --- | --- |
| Name, follow-up, switch | Tony answers by name. A direct reply continues without a name. Calling another character switches history. |
| Two people, two channels | A second participant can continue the first channel's conversation. A different channel has no recall of it. |
| Images, embeds and long answers | An attached image works with generation off. Replies to later chunks route correctly. Generated mentions do not ping. |
| Admin and regular account | Pause, enable, reset and token reporting respect scope and permissions. Test limits in a disposable profile. |
| Optional media | Check narration length, voice, disclosure, upload permissions and fidelity. Test image output only when explicitly enabled. |

## Phases 3–5 · Still open

3. **Deploy on TinyMansell.** Follow the [rollout and rollback steps](README.md#tinymansell-and-portainer). Verify GHCR write access, ARM64 build, UID 1000 read access to the mounted profile, and candidate checks on the Pi. Save the current image identity and profile before pulling latest. A master push can publish an image. Portainer rollout and command replacement are separate operations.
4. **Tune the characters.** Start with Tony. Compare representative group-chat exchanges on the chosen model before rewriting prompts. Look for distinctive voice, natural brevity, continuity and whether the bot follows the right participant. Preserve the originals. No prompt retuning has been done.
5. **Assess longer memory.** Only if short history proves limiting, consider opt-in summaries across restarts or character-specific knowledge. Decide isolation, retention, deletion and reset behavior before storage. No database, retrieval layer or persistent summaries have been added.

## Preserve the worktree

Before this rewrite, .gitignore already had a change for pi/. The untracked commands/bam.js, commands/image.js and helpers_dalle.js were existing experiments. Also preserve local audio, temp/, test/, training/, envs/ and pi/. They are outside the v3 runtime. Stage deliberately. The new src/, tests/, .dockerignore, example JSON and handoff docs were untracked at this checkpoint. Never include private profiles or prompt exports in a commit or build context.
