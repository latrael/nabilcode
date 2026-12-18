<div align="center">

# nabilcode

**A calm desktop app for your AI agents.**

One chat for Claude, Codex and Antigravity. What they make opens beside the conversation, and what they should know about you lives in [Cabinet](https://github.com/latrael/cabinet).

[![License: MIT](https://img.shields.io/badge/license-MIT-1f2a30.svg)](LICENSE)
[![macOS app](https://img.shields.io/badge/macOS-desktop%20app-1f2a30.svg)](#install-the-mac-app)
[![Your subscriptions](https://img.shields.io/badge/models-your%20own%20subscriptions-1f2a30.svg)](#why-nabilcode)
[![Forked from T3 Code](https://img.shields.io/badge/fork%20of-T3%20Code-1f2a30.svg)](https://github.com/pingdotgg/t3code)

[Why](#why-nabilcode) · [Features](#what-you-can-do) · [Install](#install-the-mac-app) · [From source](#run-it-from-source) · [Cabinet](#connect-cabinet) · [Docs](#docs)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp">
  <img alt="A thread in the weather-station project: a follow-up request, Claude's reply with an artifact card, and the HTML report it made open in the pane on the right" src="docs/readme/hero-light.webp">
</picture>

</div>

## Why nabilcode

- **You already pay for these models.** nabilcode runs the agents installed on your machine, such as Claude Code, Codex, Antigravity, Grok, Kiro and fx, with your own sign-ins. It never resells tokens.
- **One thread, any model.** Start with Claude, switch to Codex halfway through, and the thread keeps its context.
- **Agents make files, not walls of text.** Reports, tables, documents and diagrams land as files you can open, reveal in Finder, or find again later.
- **Your agents know how you work.** A short profile from Cabinet starts each thread, and agents search your notes when a task needs them.

nabilcode is a fork of [T3 Code](https://github.com/pingdotgg/t3code), reduced to the desktop app and the local web client it runs on.

## What you can do

<table>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/note-dark.webp">
  <img alt="A note about counter space, then a question that uses it, and Claude's answer sorting espresso machines by what fits" src="docs/readme/note-light.webp">
</picture>
<h3>Ask, or just take a note</h3>
<b>Ask</b> sends to the model. <b>Note</b> keeps a thought in the thread without starting a turn, and the next model you ask reads it as yours. <kbd>⇧⌘N</kbd> switches between them.
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/models-dark.webp">
  <img alt="The model picker open in the composer, with Claude and Codex models grouped by provider" src="docs/readme/models-light.webp">
</picture>
<h3>Pick any model, any time</h3>
Models are grouped by provider, with an effort setting beside them. Change model mid-thread and the next one picks up where the last left off.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/artifacts-dark.webp">
  <img alt="The Artifacts library listing a Mermaid diagram, a CSV, a Markdown itinerary and an HTML report, grouped by the chat that made them" src="docs/readme/artifacts-light.webp">
</picture>
<h3>Keep what agents make</h3>
PDFs, HTML pages, Office files, Markdown, CSV, Mermaid and images get a card under the reply and open in the side pane. <b>Library → Artifacts</b> lists them all, grouped by chat.
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/cabinet-dark.webp">
  <img alt="Settings, Cabinet page showing a connected Cabinet, its base URL, token, and the option to include your profile in new threads" src="docs/readme/cabinet-light.webp">
</picture>
<h3>Remember with Cabinet</h3>
Connect your Cabinet library and each new thread starts with your profile. Agents search it with Cabinet's tools, and <b>Save to Cabinet</b> files a message or a link there.
</td>
</tr>
</table>

Also included: chats without a project, each in its own folder under `~/Code/artifacts`; **local voice dictation** that never leaves your machine; thread search with <kbd>⌘K</kbd>; a usage view with each provider's limits and reset times; and a calm light and dark theme. Usage telemetry stays off unless you set `T3CODE_TELEMETRY_ENABLED=true`.

## Power features

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/board-dark.webp">
  <img alt="The board in a Bento layout: the weather report thread large on the left, a sourdough chat and a Portugal trip thread stacked on the right, with the project's files in the sidebar" src="docs/readme/board-light.webp">
</picture>

Running a team of agents takes more surface, so it stays out of the way until you ask for it. Turn it on in **Settings → Advanced → Show power features**. Turning it off only hides things; nothing is deleted, and server-side work like scheduled tasks keeps running.

- **Board.** Lay threads from different projects side by side in Focus, Split, Bento or 2×2 layouts, with a file drawer for the project.
- **Team.** A Lead hands work to Builder, Research and Runner members, each with fallback models, inside their usage limits. See [Team](docs/user/team.md).
- **Autonomy.** Approvals for risky actions, shell approvals in Full Access, quiet hours and daily caps for unattended work.
- **Telegram and Gmail.** Talk to your agents and approve actions from your phone, and let agents search, read and draft mail. See [Telegram](docs/user/telegram.md) and [Gmail](docs/user/gmail.md).
- **Dashboard, scheduled tasks and pull requests.** Every project at a glance, tasks that run on a schedule, and pull request views.

## How it works

```mermaid
flowchart LR
    You["Mac app or browser"] <--> Server["nabilcode server<br/>(on your machine)"]
    Server <--> Agents["Claude Code · Codex<br/>Antigravity · ACP agents"]
    Server <--> Cabinet[("Cabinet")]
    Agents --> Files[("Your projects<br/>~/Code/artifacts")]
```

1. **The app talks to a local server.** The desktop app bundles it; `vp run dev` runs it for a browser. It keeps threads, projects and settings in `~/.t3`.
2. **Agents run as the CLIs you already use.** The server starts Claude Code, Codex or an ACP agent as a subprocess, with your own sign-in, and turns its output into the thread you see.
3. **Cabinet is optional.** Without it, nabilcode is a chat app for your agents. With it, they share one memory of you and your work.

## Install the Mac app

Build it on your Mac and drag it to Applications:

```bash
vp run dist:desktop:dmg:arm64
```

The DMG lands in `release/` as `nabilcode-<version>-arm64.dmg`. Because you built it, macOS opens it without a Gatekeeper prompt. To update, `git pull` and build again.

You can also build it on GitHub: run the **Mac app** workflow under Actions, or push a `v*` tag to attach the DMG to a release. A downloaded build is unsigned, so open it the first time with right-click → **Open**. See [Release](docs/operations/release.md).

The installed app keeps its data in `~/.t3/userdata`, separate from the dev app's `~/.t3/dev`. To bring projects and channels over, quit the dev app and copy the folder before the installed app's first launch: `cp -R ~/.t3/dev ~/.t3/userdata`.

## Run it from source

You need at least one agent installed and signed in, for example `claude auth login` for Claude Code, `codex login` for Codex, or the `agy` CLI for Antigravity.

nabilcode uses [Vite+](https://viteplus.dev). Install its `vp` command, then install dependencies from the repository root:

```bash
curl -fsSL https://vite.plus | bash
vp i
```

If your shell can't find `vp` (nvm can reorder `PATH`), call it as `~/.local/share/vite-plus/bin/vp`.

Start the desktop app:

```bash
vp run dev:desktop
```

Or the server and the web app, then open the **pairing URL** it prints (the bare address won't sign a new browser in):

```bash
vp run dev
```

If something already uses the default ports (5733 and 13773), shift them with `T3CODE_PORT_OFFSET=200 vp run dev:desktop`. Dev state lives in `~/.t3/dev`, separate from any installed copy.

To try a turn without paying for a model, pick **Replay (dev)** in the model picker. It replays recorded turns through the real pipeline.

## Connect Cabinet

Start Cabinet from [its repository](https://github.com/latrael/cabinet). A sample library is a good place to start:

```bash
pnpm cabinet init ~/Cabinet-Sandbox --sample
pnpm cabinet start --library ~/Cabinet-Sandbox
```

Then in nabilcode, open **Settings → Cabinet**:

1. Turn **Cabinet** on and set the base URL to `http://127.0.0.1:4747`. Use `127.0.0.1` rather than `localhost` so Cabinet trusts the loopback connection.
2. Optionally paste a Cabinet token. On the same machine it isn't needed; it attributes writes, and agents never get it. **Status** should read **Connected**.
3. Under **Advanced**, paste a plain agent token from Cabinet's **Settings → Agents**, without review access, so **Agent tools** reads **Active**.

See [Cabinet](docs/user/cabinet.md) for what agents get and how **Save to Cabinet** works.

## Docs

|                                                    |                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Composer](docs/user/composer.md)                  | Ask and Note, models, effort, attachments and context                                                                                                                          |
| [Threads and sidebar](docs/user/thread-sidebar.md) | Chats, projects, search, pinning                                                                                                                                               |
| [Artifacts](docs/user/artifacts.md)                | Where files are saved, cards, the pane and the library                                                                                                                         |
| [Cabinet](docs/user/cabinet.md)                    | Connecting Cabinet and what agents can do with it                                                                                                                              |
| [Power features](docs/user/power-features.md)      | What the switch shows and hides                                                                                                                                                |
| [Voice input](docs/user/voice-input.md)            | Local dictation in the composer                                                                                                                                                |
| [Providers](docs/user/providers-claude.md)         | [Claude](docs/user/providers-claude.md) · [Codex](docs/user/providers-codex.md) · [Antigravity](docs/user/providers-antigravity.md) · [ACP agents](docs/user/providers-acp.md) |
| [Keyboard shortcuts](docs/user/keybindings.md)     | Every shortcut and how to change it                                                                                                                                            |
| [All docs](docs/README.md)                         | User guides, internals and operations                                                                                                                                          |

## Development

```bash
vp run check:changed
```

This runs format, lint, knip, typecheck and the tests next to your changes. For a single file, run `vp test run <file>`. Browser tests need Playwright's Chromium once: `cd apps/web && vp exec playwright install chromium`. [AGENTS.md](AGENTS.md) has the rest.

## License

[MIT](LICENSE). nabilcode is forked from [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools.
