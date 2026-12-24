# GPT Discord Bot

Continuing the v3 upgrade? See the [project handoff](HANDOFF.md) for the current checkpoint, test plan and remaining phases.

Each character has a name and a prompt. Write "Jeff, what should we play next?" in a server channel. Reply directly to Jeff's message to continue, or address Frank to switch characters. The earliest whole name wins, case-insensitively. Everyone in the channel shares that character's conversation. Other channels and threads have separate histories.

The bot sends addressed messages, up to four attached PNG/JPEG/WebP images, the selected prompt, and recent turns to OpenAI's [Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses). Images are replaced by a note on future turns. It requests `store: false`. Tell server members what gets sent. Keep secrets out of character prompts.

## Local setup

Use Node.js 24.17+ and npm. On an existing installation, **keep your env file** and read [the migration notes](#upgrading-from-v2) first.

1. In the [Discord developer portal](https://discord.com/developers/applications), create a bot, enable Message Content Intent and install it to a server with bot and applications.commands scopes. Give it View Channel, Send Messages and Read Message History. Include Embed Links, Attach Files and Send Messages in Threads where needed.
2. For a fresh install, copy `.env.example` to `.env` and `personalities.example.json` to `personalities.json`. Fill in DISCORD_TOKEN, [OPENAI_API_KEY](https://platform.openai.com/api-keys) and your Discord user ID in ADMIN_IDS. Use GUILD_ID for a single test server. Leave APPLICATION_ID blank to discover it.
3. Run these checks from the repo root.

```sh
npm install --ignore-scripts
npm test
npm run check
npm run doctor
```

The offline tests use Node's test runner. The config check prints counts and limits. Doctor reads the Discord application and OpenAI chat model metadata without posting or generating content. A successful check doesn't prove billing, gateway intents, channel permissions or media access.

4. Run `npm run deploy` once and again when command definitions change. **This overwrites the application's commands in the selected scope.** GUILD_ID limits both registration and incoming events to that server. Empty means global registration and all installed servers. Changing scope leaves the old scope's registrations in place.
5. Run `npm start`. Check for a Discord login, then try `/personalities`, address a character and reply without its name. Run only one instance per token to avoid duplicate responses.

## Commands

| Who | Commands | Behavior |
| --- | --- | --- |
| Everyone | /help, /personalities, /speakers, /token-count | Private responses. Public lists omit character prompts. |
| Bot admins | /disable, /enable | Pause or resume non-admin use in this server. |
| Bot admins | /add-personality, /reset | Add a temporary character. Reset a name or `all` across this server's channels, removing matching temporary characters. |
| Bot admins | /token-reset | Start a new shared chat budget window across servers. |
| Bot admins | /tts, /say, /sample | Narrate text or a channel message ID, a recent bot reply by position or ID, or a voice preview. |
| Bot admins | /image | Generate a PNG when IMAGE_ENABLED=true. |

Media results are public in the invoking channel. Speech uses [Realtime](https://developers.openai.com/api/docs/guides/realtime-conversations) and returns a WAV. Generative narration can deviate from the script. Limit text to 1,500 characters. /say defaults to the newest bot text reply among the last 100 messages. Reading older messages requires Read Message History.

## Configuration and limits

See [.env.example](.env.example) for all switches and [personalities.example.json](personalities.example.json) for the prompt format. BOT_ENV_FILE selects an alternate profile instead of .env. Process variables override matching file keys. Relative paths resolve from the working directory. Restart to apply changes.

- ADMIN_IDS is a comma-separated allowlist. Discord moderator permissions alone grant no bot admin access. With an empty list, nobody can use admin commands.
- HISTORY_TURNS defaults to five user/assistant pairs per channel and personality. Zero disables stored turns. Memory is capped at 500 conversations and 2,000 reply IDs. Restart clears history, usage, pauses and temporary characters.
- Optional `SHARED_CHARACTERS` is a comma-separated list of configured names. Leave blank for isolation. Listed characters receive Discord usernames and see excerpts from other listed characters among the four most recent retained exchanges in the same channel. Each excerpt includes up to 400 characters of user text and 600 of reply text. This adds input tokens. Ordinary chatter and image attachments are excluded. Each character still answers only when addressed and keeps its own history. A named reset removes that character's turns, but other replies may refer to them. Use `/reset all` for a clean slate. Zero history disables the shared window too.
- TOKEN_LIMIT defaults to 20,000 total chat tokens shared by non-admins per hour. TOKEN_RESET_MS changes the window. Requests include history and image input. User calls run one at a time and the last call can exceed the threshold. Admin chat is counted separately and bypasses the limit. Speech and image generation are billed separately. This is a soft limit. Use provider-side controls for spend.
- MAX_OUTPUT_TOKENS defaults to 1,000. OPENAI_MODEL defaults to gpt-6-luna. TTS_MODEL and IMAGE_MODEL are independent. Image input works with vision-capable chat models even when generation is off.
- IMAGE_ENABLED also lets anyone ask a character for a picture, such as "Tony make a picture of a cat". To edit, attach a PNG/JPEG/WebP or reply to a message containing one and say "Tony put him in a boat". Replying to the bot's own picture needs no name. While enabled, a replied-to image is sent to OpenAI with the message. IMAGE_LIMIT defaults to 10 attempts shared by non-admins across servers per TOKEN_RESET_MS window, including failures. Zero restricts pictures to admins, who bypass the limit. /token-reset clears it. IMAGE_QUALITY defaults to low and also applies to /image. The bot needs Attach Files and Read Message History permissions.
- REPLY_MODE controls Discord quoting, EMBED_RESPONSE enables thumbnails, CASE_MODE accepts upper or lower, and DISABLED_REPLIES controls pause notices. BOT_REPLIES can cause loops with other bots. Leave it false unless coordinated.

## Upgrading from v2

The old command directory and event scanner have been replaced with explicit handlers. Old .env profiles can stay in place. To test a different profile in PowerShell 7, set `$env:BOT_ENV_FILE = 'pi/tony.env'` before running commands. Clear it with `Remove-Item Env:BOT_ENV_FILE`.

| Old setting | Current behavior |
| --- | --- |
| CLIENT_TOKEN, CLIENT_ID, ADMIN_ID | Aliases for DISCORD_TOKEN, APPLICATION_ID, ADMIN_IDS |
| personality_NAME, personality_NAME_thumbnail | Loaded when PERSONALITIES_FILE is unset |
| MSG_LIMIT | Half the message count, rounded down, unless HISTORY_TURNS is set |
| TOKEN_NUM, TOKEN_RESET_TIME | Aliases for TOKEN_LIMIT and TOKEN_RESET_MS. Legacy zero values use bounded defaults. |
| GPT_MODEL, TikTok credentials, old reply templates | Ignored. Set OPENAI_MODEL explicitly to choose another Responses model. |

For an optional migration, run `npm run export-personalities` with the old profile selected. It writes only character definitions to a new private `personalities.json` and refuses to overwrite a file. Review it before setting PERSONALITIES_FILE. Keep credentials and private prompts out of Git.

Re-register commands after upgrading. /reload and TikTok voices are retired. Restart to reload code. The old voice samples remain in the repository and are excluded from Docker builds.

## TinyMansell and Portainer

The Git stack uses `docker-compose.yml` on master. Keep PROJECT_PATH set to `/home/dartmouth/gpt-discord-bot` and ENV_NAME set to `tony` for the existing profile. The file mounts read-only at /app/.env. The image runs as the node user (UID 1000), which needs read access. If using JSON, add a second read-only bind from the host file to /app/personalities.json and set PERSONALITIES_FILE=/app/personalities.json. The default stack requires only the existing env file.

CI tests pull requests. Master builds publish linux/arm64 and linux/amd64 images to GHCR using the repository token. The existing package must allow Actions write access. When the lockfile is absent, CI resolves it once, uploads the npm-lock artifact and reuses it for the image. Commit the generated lockfile after the first networked install. Pin BOT_TAG to a published full commit SHA for repeatable rollouts, or use latest.

Before replacing the running service, record its image ID, preserve the old profile and test a published candidate on the Docker host. These commands assume a shell with access to the private image if applicable.

```sh
image="ghcr.io/jrdnrgrs/gpt-discord-bot:$BOT_TAG"
docker pull "$image"
profile=/home/dartmouth/gpt-discord-bot/tony.env
docker run --rm -v "$profile:/app/.env:ro" "$image" node index.js --check
docker run --rm -v "$profile:/app/.env:ro" "$image" node index.js --doctor
```

After successful checks, set BOT_TAG and redeploy the stack in Portainer with an image pull. Register the new slash commands once with `docker run --rm -v "$profile:/app/.env:ro" "$image" node deploy-commands.js`. Include the JSON bind on each run if applicable. Verify one text reply, a follow-up, an image attachment and a reset. A running container alone only confirms the process is alive. To roll back, restore the previous image and profile, then register the matching commands again.
