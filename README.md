<h1 align="center">nabilcode</h1>

<p align="center">A desktop harness for your AI agents: Slack-style channels and group chats, a board for your docs, a team that hands out work within its usage limits, Telegram and Gmail, and memory wired into <a href="https://github.com/latrael/cabinet">Cabinet</a>.</p>

<p align="center">
  <img src="./docs/screenshots/board.png" width="100%" alt="nabilcode board: the #clamp-helper channel as the main card with a note, an agent turn, and a later note in posting order, the README and a decisions note open as Markdown cards beside it, and the composer showing the Note toggle and Replying to the last agent" />
</p>

nabilcode runs the coding agents already installed on your machine: Claude Code, Codex, and ACP agents such as Antigravity, Grok, Kiro, and fx. Each project gets `#channels` where you write notes and `@` an agent when you want work done, next to a board of its notes, PDFs, and diffs. Cabinet, a separate local app, holds what your agents know about a project. nabilcode reads from it, writes to it, and gives agents Cabinet's MCP tools.

It is forked from [T3 Code](https://github.com/pingdotgg/t3code) and reduced to the desktop app and the local web client it runs on.

## What you get

### Channels

- **`#channels` per project.** Each project in the sidebar holds its channels. **General** channels sit outside any project for everything else. Choose the folder they work in under **Settings → Threads → General folder**.
- **Notes by default, agents on `@`.** Type a message and it posts as a note. No model needs to be picked first. `@claude`, `@codex`, `@gemini` (or `@antigravity`), `@grok`, or `@kiro` runs that agent with the channel as context. You can also pick a specific model from the `@` menu. Every reply shows which agent wrote it.
- **Keep talking to the last agent.** Once you've `@`'d an agent, plain messages go to that agent with the same model and effort. The composer says who you're replying to. Press **Note** to write notes again, and press it again to go back.
- **Group chats.** `@claude @codex review this` asks both, one after the other, and each sees the earlier answers. `@all` asks every agent you're signed in to. The message shows once, and the queue says how many agents are still to answer.
- **Effort per mention.** When you `@` a model, its reasoning control (Low to Max, plus Fast where the model supports it) appears in the composer for that message.
- **Notes stay in order.** Notes and agent turns appear in the order you posted them.
- **Clean out a channel.** **Clean out** clears the history and ends the agent session but keeps the channel, so you can start fresh without making a new one.
- **Settle what's done.** A finished channel shows a one-click **Settle**, and **Un-settle** brings it back. Auto-settle is off by default. When you turn it on, it never hides a channel with a result you haven't read.

<p align="center">
  <img src="./docs/screenshots/mention.png" width="49%" alt="The @ menu in the composer listing @codex, @claude, and @replay-dev, then individual models from each provider" />
  <img src="./docs/screenshots/effort.png" width="49%" alt="A message addressed to Claude Opus 5.5 with its reasoning menu open: Low, Medium, High, Extra High, Max, and Standard or Fast" />
</p>

### The board

- **A bento board per project.** Pick Focus, Split, Bento (8+4), or 2×2. Drag cards between slots and drag an edge to resize; widths snap to a 12-column grid. Each project keeps its own layout.
- **Thread cards.** The live channel is the main card. Open other channels beside it, then click **Focus** to swap one into the main card.
- **Across projects.** **Add card** can open a channel from another project, and **Split across projects** (also in the command palette) fills a 2×2 board with the latest channel from your most active projects. Cards from another project show its name and send to it.
- **Notes, documents, and diffs as cards.** In the Files drawer, open Markdown, PDFs, and HTML pages from the repo, or notes and PDFs from Cabinet. PDF and HTML previews are read-only, and HTML pages can load relative assets in their folder and subfolders. Type or paste a path in the drawer to browse any folder, not just the current project's. Use **Open document…** in the command palette to search your home folder or paste a path. Diff cards show a thread's full diff.
- **Links in chat open on the board.** Clicking a Markdown, PDF, or HTML link in a message opens it as a card. The board moves from Focus to Split to Bento as you open more, and back again as you close them.
- **Edit Markdown in place.** Click **Edit** on a note card and write in its formatting (**Rich**) or as raw Markdown (**Text**). Press ⌘S to save back to Cabinet or the repo. If the note changed in Cabinet while you were editing, you choose whether to reload or overwrite.
- **Quote from PDFs.** Select text and choose **Cite to thread** to attach it to your next message, or **Save quote to Cabinet** to keep it.
- **Terminals in the sidebar.** A project's **New terminal** button opens a shell in its root or in one of its worktrees. Each terminal has its own row, so you can leave it and come back. The shell keeps running while you're away.

### Dashboard and notifications

- **Every project at a glance.** **Dashboard** in the top bar (or ⌘K) shows a card per project: what's running, what needs you, when it was last active, and its latest channels, busiest first. A strip at the top shows the newest finished or running task.
- **Follow finished tasks.** Turn it on from the dashboard or ⌘K, and the app opens each channel as it finishes. It waits while you're typing or have a dialog open.
- **macOS banners.** A finished, failed, or waiting channel raises a system banner even with the app in front, unless you're looking at it. If banners are off, an in-app toast appears instead.
- **Pinned chats as cards.** Pinned channels sit at the top of the sidebar as a grid of cards. **Hide project** in a project's menu archives it, with Undo. Bring it back from **Settings → Projects**.

### Telegram

- **Your agents on your phone.** Connect a bot in **Settings → Telegram**, link your account with a one-time code, and send `/threads` to pick the channel it talks to. Messages go to that channel's agent, and the reply comes back to the chat.
- **Approve from anywhere.** When an agent asks for approval or a quick choice, it arrives as buttons you tap.
- **Voice notes.** Send a voice note and the computer running nabilcode transcribes it with its local voice model, so the audio never leaves it. The bot shows what it heard before passing it on.
- **Agents can message you.** Agents get a tool to send you a short Telegram message when a long task finishes or something needs you.
- **Check in.** With the bot pointed at the Team thread, `/status` shows what needs you, what's in flight, and what finished today. `/audit` lists recent approvals and agent actions.
- Only linked accounts can use the bot. It runs on the computer hosting nabilcode, so it goes quiet while that computer sleeps. See [docs/user/telegram.md](./docs/user/telegram.md).

### Cabinet

- **Cabinet notes that stay in sync.** `[[wikilinks]]` open the linked note. Ticking a checklist box saves it to Cabinet. Edits made in Cabinet appear in the open card.
- **`@` mentions for Cabinet.** Type `@` in the composer to mention a Cabinet note. The agent gets its id and fetches the full note with Cabinet's tools.
- **Agents that know your project.** **Ingest into Cabinet** links a repo to a Cabinet project and copies its README, AGENTS.md, CLAUDE.md, and `docs/` into Cabinet as notes. Agents then get Cabinet's MCP tools and a short project brief on their first turn.
- **Memory proposals.** When an agent wants Cabinet to remember something, it proposes it instead of writing it. Approve, edit, or reject proposals in the dock under the board. Badges show which channels and projects have proposals waiting.

<p align="center">
  <img src="./docs/screenshots/cabinet-settings.png" width="80%" alt="Settings, Cabinet panel showing a connected Cabinet, agent tools active, the base URL, harness and agent tokens, MCP transport, and Test connection" />
</p>

### Agents and usage

- **Your subscriptions.** nabilcode drives the agents you are already signed in to. It does not resell tokens.
- **Agents know their limits.** Each turn starts with a one-line note of how much of its usage window the agent has left. Agents can also check every provider's remaining usage with a tool before handing off work.
- **Limits at a glance.** **Usage → Limits** shows session and weekly quota, with reset times, for Codex, Claude, and Antigravity. Antigravity's limits come from the `agy` CLI's own sign-in in your system keychain, so macOS asks for permission the first time.
- **Antigravity subagents.** Antigravity's subagent activity streams into the channel, nested under the step that started it.
- **Bring your history.** The Welcome page imports Claude Code and Codex history, and Antigravity conversations started in Zed. Imported Antigravity threads continue with their full context.
- **Private by default.** Usage telemetry is off unless you set `T3CODE_TELEMETRY_ENABLED=true`.

<p align="center">
  <img src="./docs/screenshots/usage.png" width="80%" alt="Usage, Limits tab with session and weekly quota bars and reset times for Codex and Claude" />
</p>

### The team

- **A roster with fallbacks.** **Settings → Team** sets up a Lead, Builder, Research, and Runner, each with an ordered list of models (for example Codex, then Gemini). **Add suggested team** fills in a starting roster. When the app picks a member on its own, it skips models past 85% of a usage window, keeping the rest for work you start yourself.
- **The Lead hands work out.** **Create Team thread** in **Settings → Team** starts the channel the Lead runs in. Ask the Lead there and it assigns parts of the job to members, in any project. Each task shows as a card naming the member and any model it fell back from, and results come back to the Lead. For bigger work in one repository, the Lead can start a project team whose lead splits the work and reports back.
- **Talk to a member directly.** `@builder` in the Team thread runs that member instead of the Lead. The header shows each member's remaining usage.
- **Who's doing what.** The ledger lists what needs you, what's in flight, and what finished in the last day, in the Lead's turn summary, on the dashboard, and in Telegram's `/status`. Ask the Lead to cancel, reopen, or reassign a task, or to record a decision.
- **Scheduled and background work.** A scheduled task can run as a member marked **Unattended**. **GitHub watch** (in **Settings → Scheduled tasks**) sends new issues, PRs, review comments, and failed Actions runs to the team for triage, with a daily Telegram digest.
- **Local models on another computer.** A member's list can include OpenCode models (Ollama or LM Studio) on a linked computer, such as a PC. Work assigned to that member runs there, and if the PC is asleep, the next model in the list takes over.
- **Gmail and Grok.** Connect one Gmail account in **Settings → Gmail** and every agent can search, read, label, and draft mail. New inbox mail goes to the Team thread. An **External** member, such as a Grok Automation, joins the team by email. See [docs/user/gmail.md](./docs/user/gmail.md).

### Autonomy

- **Approvals for risky actions.** Agents ask before deleting a project or scheduled task, or sending an email. Answer in **Settings → Autonomy** or with Telegram buttons.
- **Shell approvals in Full Access.** Even in Full Access, nabilcode asks before pushing to the default branch, merging a PR, force pushing, force-deleting outside the workspace, or sending mail from the shell. Each check is a switch in **Settings → Autonomy → Shell approvals**. Claude Code is always covered and Codex is covered through your Codex rules. Grok and Kiro in Full Access run commands without asking, so they are not.
- **Limits on unattended work.** Quiet hours restrict unattended runs to free or local models you pick and silence Telegram. Daily caps limit how many runs start per provider and role.
- See [docs/user/team.md](./docs/user/team.md) for the team and autonomy settings.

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

Then in nabilcode, go to **Settings → Cabinet**. Turn Cabinet on, set the base URL (use `http://127.0.0.1:4747` rather than `localhost`), and paste both tokens. The status should read **Connected**, and **Agent tools** should read **Active**.

### 4. Try it

1. In the sidebar, hover a project and choose **New channel**.
2. Write a note with your plan, then `@claude` (or another agent) to start the work.
3. Keep replying to the same agent, or press **Note** to jot something down without running it.
4. Hover the project and choose **Ingest into Cabinet**, then switch the Files drawer to **Cabinet** to open notes and PDFs as cards.
5. Review anything the agent proposes in the **Memory Proposals** dock.

To watch a turn without paying for a model, `@replay-dev` in a channel. It replays recorded turns through the real pipeline for free.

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
