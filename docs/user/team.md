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

Daily limits count unattended run starts by provider and team role and reset at local midnight. T3 checks the limits again when a run starts.

### Shell approvals

In **Settings → Autonomy → Shell approvals**, each switch controls whether T3 asks before a matching shell command in a Full Access turn. The switches start enabled and apply to the Team Lead, delegated runs, and other Full Access threads on that environment. Start a new turn after turning them on. T3 holds the command until you answer in the app or on Telegram, and Allow applies to that one command. A denied command, or one T3 fails to check, does not run.

| Switch                             | What T3 checks                                                                                                                                                                                                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push to the default branch         | `git push` that updates the remote's default branch, including a bare `git push` or `git push origin HEAD` from that branch. Without a recorded default, `main` and `master` count. T3 also asks when it cannot tell where a push goes, such as `--all` or a branch name in a variable. |
| Merge a pull request               | `gh pr merge`.                                                                                                                                                                                                                                                                          |
| Force push                         | `-f`, `--force`, `--force-with-lease`, `+` refspecs, and `--mirror`.                                                                                                                                                                                                                    |
| Force-delete outside the workspace | `rm` with both recursive and force flags when a path is outside the thread's workspace (its worktree, if any) or T3 cannot resolve it there.                                                                                                                                            |
| Send email or messages             | `sendmail`, `msmtp`, `gog gmail send`, and `gws gmail users messages send`, whoever the recipient is.                                                                                                                                                                                   |

What each provider enforces:

- **Claude Code** checks every Bash and Monitor command through a hook that runs even in bypass-permissions mode, and tells Claude why a command was denied. A Claude Code release too old to block on a failed hook refuses to start the session and asks you to update.
- **Codex** has no way for T3 to see a command before it runs in Full Access, unless one of your Codex rules prompts for it. With a switch on, T3 lets those prompts through and answers them: it asks you when the command matches a switch and allows it otherwise. To cover the switches, add rules like these to `~/.codex/rules/default.rules` (see the [Codex rules guide](https://developers.openai.com/codex/rules)):

  ```python
  prefix_rule(pattern = ["git", "push"], decision = "prompt")
  prefix_rule(pattern = ["gh", "pr", "merge"], decision = "prompt")
  prefix_rule(pattern = ["rm", ["-rf", "-fr"]], decision = "prompt")
  prefix_rule(pattern = [["sendmail", "msmtp"]], decision = "prompt")
  ```

  Without a matching rule, Codex runs these commands directly. If the thread sets its own approval policy, rule prompts that match no switch come to you as usual.

- **ACP agents** are checked when they ask T3's permission before running a command, or run it through T3's terminal (Devin, from the ACP Registry). A denied request is rejected without a reason. In Full Access, Grok and Kiro run commands without asking, so T3 does not see them.

Shell approvals match recognized commands at these entry points. Scripts, aliases, `xargs`, API calls, and other tools can still take the same actions in Full Access. Use the provider's sandbox or an isolated environment when a process must not be able to do something.
