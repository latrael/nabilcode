# Team

The team is a roster of named members you set up in **Settings → Team**. Each member has a role (Lead, Builder, Research, or Runner), instructions, and an ordered list of models.

## Set up a roster

Open **Settings → Team** and choose **Add suggested team** to start from the providers you have connected: a Lead on Claude Opus, a Builder on Codex then Gemini 4 Neon, and Research and Runner on Gemini. A model that is not available is left out, and the page says which. You can also add members one at a time.

For each member you can set:

- **Handle:** what you type after `@` to reach the member. Handles are lowercase and unique.
- **Role:** the roster needs exactly one Lead.
- **Instructions:** what the member is for.
- **Unattended:** lets the app pick this member for scheduled and background work with nobody watching.
- **Models, in order:** the first model with usage left is the one used.

## Fallback and the reserve

When the app picks a model for a member on its own, it walks the member's list and skips a model whose provider is disabled or signed out, or whose usage window has reached the reserve, 85% by default. The reserve keeps the last part of each window for work you start yourself. A window that has reset counts as fresh, and a provider that reports no limits is treated as having room.

You can change the reserve on the same page. If every model in a list is out, the member is unavailable until the earliest window resets.

Agents can call `t3_team_roster` to see each member, the model it would get right now, whether that is a fallback, and the account's usage.

## The Team thread

Choose **Create Team thread** in **Settings → Team** to start a General channel named "team". The Lead runs there on the first model in its list, in full access. **Open** jumps to it, and **Unlink** stops treating it as the Team thread without deleting it.

Ask the Lead for something and it hands parts of the work to members. Each member's task shows in the thread as a delegated task card and runs on the member's current model, falling back down its list past the reserve. A task can run in another project, so the Lead can send a Builder to work in a repository. When a member finishes, its result wakes the Lead, which carries on from there. Members never get more access than the Team thread has.

When the Lead's turn started on its own, such as from a schedule, it can only hand work to members marked **Unattended**.

## Project teams

For bigger work in one repository, the Lead can start a project team: it hands the task to the Lead member as a project lead in that project. The project lead splits the work among members, who run in the same project, and reports back to the Lead when they finish. The Lead hears from a project lead more than once: when it hands work out, and again with its report.

A project lead can only assign work in its own project, and its members cannot assign work at all.

Only the Lead in the Team thread can assign work. Talking to a member directly with `@` arrives in a later update.

## Who's doing what

The team keeps no separate task list: it reads the Team thread's tasks, and anything under them, as they are. That gives three groups: **needs you** (an approval or question is waiting), **in flight** (running or queued, with the member, model and project), and **done** in the last 24 hours (completed, failed or cancelled, with the start of the result).

- **Lead:** each turn in the Team thread starts with a short summary of the ledger, left out when it is empty. `t3_team_ledger` returns the full lists.
- **Dashboard:** a Team section lists what needs you and what is in flight, each linking to its thread. It appears when there is something to show.
- **Telegram:** while your Telegram thread is the Team thread, `/status` answers with the three groups instead of the thread's status.

## Autonomy

Open **Settings → Autonomy** to answer approval requests, see recent agent activity, and set limits on unattended work. T3 asks before an agent deletes a project or scheduled task through a T3 tool. You can answer in the app from a device with permission to manage the environment's settings, or from a linked Telegram account. In Telegram, `/audit` shows recent approvals and actions.

During quiet hours, unattended runs can start only on free or local models you select, and proactive Telegram messages are silenced. The window uses the environment's local time. An empty model list pauses unattended starts during the window.

Daily limits count unattended run starts by provider and team role and reset at local midnight. T3 checks the limits again when a run starts. The provider's own controls still govern commands and tools it runs directly.
