<h1 align="center">nabilcode</h1>

<p align="center">A calm desktop command center for your AI agents: one chat app for Claude, Codex and Antigravity, with notes, artifacts, and memory wired into <a href="https://github.com/latrael/cabinet">Cabinet</a>.</p>

nabilcode runs the coding agents already installed on your machine: Claude Code, Codex, and ACP agents such as Antigravity, Grok, Kiro, and fx. It uses your own subscriptions and does not resell tokens. Cabinet, a separate local app, holds what your agents know about you and your projects.

It is forked from [T3 Code](https://github.com/pingdotgg/t3code) and reduced to the desktop app and the local web client it runs on.

## What you get

- **Chats and Projects.** The sidebar starts with **New thread** and **Search threads**, then **Chats** (threads with no project) and **Projects**. Each list shows five threads and **Show more** reveals the rest.
- **Any model, mid-thread.** Pick a model and effort in the composer, and switch to another model or provider at any point. The thread keeps its context.
- **Ask or Note.** The composer's **Ask** sends to the model. **Note** posts a note for yourself that starts no turn; the next model you ask sees it as your note. Press ⌘⇧N to switch.
- **Artifacts.** Files an agent makes, such as PDFs, HTML pages, documents and images, appear as cards under its reply and open in a pane beside the chat. **Library → Artifacts** lists them all.
- **Cabinet.** Each new thread can start with your short Cabinet profile, and agents search your notes with Cabinet's tools when they need them. **Save to Cabinet** on a message, or on a link, files it in your library. See [docs/user/cabinet.md](./docs/user/cabinet.md).
- **Local voice dictation.** Dictate into the composer with a speech model that runs on your own machine. See [docs/user/voice-input.md](./docs/user/voice-input.md).
- **Usage at a glance.** The sidebar footer shows when a provider is close to its usage limit.
- **Private by default.** Usage telemetry is off unless you set `T3CODE_TELEMETRY_ENABLED=true`.

## Power features

Teams of agents and the surfaces around them are off by default. Turn them on in **Settings → Advanced → Show power features**. Turning them off only hides them; nothing is deleted. See [docs/user/power-features.md](./docs/user/power-features.md).

- **Team.** A Lead hands work to Builder, Research and Runner members, each with fallback models, within their usage limits. See [docs/user/team.md](./docs/user/team.md).
- **Autonomy.** Approvals for risky actions, shell approvals in Full Access, quiet hours and daily caps for unattended work.
- **Telegram and Gmail.** Talk to your agents and approve actions from your phone, and let agents search, read and draft mail. See [docs/user/telegram.md](./docs/user/telegram.md) and [docs/user/gmail.md](./docs/user/gmail.md).
- **Dashboard, board and pull requests.** Every project at a glance, a board of cards per project, and pull request views.
- **Usage page and scheduled tasks.** Quota and cost with reset times, and tasks that run on a schedule.

## Install the Mac app

Build it on your Mac and drag it to Applications:

```bash
vp run dist:desktop:dmg:arm64
```

The DMG lands in `release/` as `nabilcode-<version>-arm64.dmg`. Because it is built on your machine, macOS opens it without a Gatekeeper prompt. To update, `git pull` and build again.

You can also build it on GitHub: run the **Mac app** workflow under Actions, or push a `v*` tag to attach the DMG to a release. A downloaded build is unsigned, so open it the first time with right-click → **Open**. See [docs/operations/release.md](./docs/operations/release.md).

The installed app keeps its data in `~/.t3/userdata`, separate from the dev app's `~/.t3/dev`. To bring your projects and channels over, quit the dev app and copy the folder before the installed app's first launch: `cp -R ~/.t3/dev ~/.t3/userdata`.

## Run it from source

### 1. Install the toolchain

nabilcode uses [Vite+](https://viteplus.dev). Install its `vp` command, then install dependencies from the repository root:

```bash
curl -fsSL https://vite.plus | bash
```

```bash
vp i
```

If your shell can't find `vp` (nvm can reorder `PATH`), call it directly as `~/.local/share/vite-plus/bin/vp`.

You also need at least one agent installed and signed in, for example `claude auth login` for Claude Code, `codex login` for Codex, or signing in to the `agy` CLI for Antigravity.

### 2. Start the app

To run the desktop app:

```bash
vp run dev:desktop
```

To run the server and the web app instead:

```bash
vp run dev
```

Open the **pairing URL** the dev runner prints. The bare address alone won't sign a new browser in.

If another process already uses the default ports (5733 and 13773), shift them:

```bash
T3CODE_PORT_OFFSET=200 vp run dev:desktop
```

Dev state lives in `~/.t3/dev`, separate from any installed copy.

### 3. Connect Cabinet

Start Cabinet from its own repository. Use a sandbox library while you try things out:

```bash
pnpm cabinet init ~/Cabinet-Sandbox --sample
```

```bash
pnpm cabinet start --library ~/Cabinet-Sandbox
```

In Cabinet, under **Settings → Agents**, create two tokens:

- a **harness token** with **Can review memory proposals** turned on. nabilcode uses it for reading, writing, and reviewing proposals. Agents never receive it.
- a plain **agent token**. Agents use it for Cabinet's MCP tools.

Then in nabilcode, go to **Settings → Cabinet**. Turn Cabinet on, set the base URL (use `http://127.0.0.1:4747` rather than `localhost`), and paste the harness token. The status should read **Connected**. Under **Advanced**, paste the agent token so **Agent tools** reads **Active**.

### 4. Try it

1. Click **New thread** in the sidebar and send a message to the model you picked.
2. Switch to **Note** to jot something down without running a model, then back to **Ask**. Change the model mid-thread if you like.
3. Ask an agent to make a document. Open its card from the reply, or find it under **Library → Artifacts**.
4. Choose **Save to Cabinet** on a message to keep it in your library.

To watch a turn without paying for a model, pick `replay-dev`. It replays recorded turns through the real pipeline for free.

## Checks

```bash
vp run check:changed
```

This runs format, lint, knip, typecheck, and the tests next to your changes. For a single file, run `vp test run <file>`. Browser tests need Playwright's Chromium once:

```bash
cd apps/web && vp exec playwright install chromium
```

## License

[MIT](./LICENSE). nabilcode is forked from [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools.
