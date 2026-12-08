# Team

The team is a roster of named members you set up in **Settings → Team**. Each member has a role (Lead, Builder, Research, or Runner), instructions, and an ordered list of models. An External member, such as a Grok automation, works outside T3 and trades email with the team instead; see [Gmail](gmail.md#grok-and-other-external-members).

## Set up a roster

Open **Settings → Team** and choose **Add suggested team**. The suggested roster uses Claude Opus for Lead, Codex then Gemini 4 Neon for Builder, and Gemini for Research. The Runner starts with available local OpenCode targets, followed by Gemini. The page lists any suggested cloud models it could not find. You can also add members one at a time.

For each member you can set:

- **Handle:** what you type after `@` to reach the member. Handles are lowercase and unique.
- **Role:** the roster needs exactly one Lead.
- **Instructions:** what the member is for.
- **Unattended:** lets the app pick this member for scheduled and background work with nobody watching.
- **Models, in order:** put your preferred model first and fallbacks after it.

## Fallback and the reserve

When the app picks a model for a member on its own, it walks the member's list and skips offline environments, providers that are disabled or signed out, and models that have reached the reserve, 85% by default. The reserve keeps the last part of each usage window for work you start yourself. A window that has reset counts as fresh. Providers with unknown limits remain eligible. OpenCode's local Ollama and LM Studio models have no service quota and still count toward any time budget.

You can change the reserve on the same page. If every model in a list is out, the member is unavailable until the earliest window resets.

Agents can call `t3_team_roster` to see each member, the model it would get right now, whether that is a fallback, and the account's usage.

## The Team thread

Choose **Create Team thread** in **Settings → Team** to start a General channel named "team". The Lead runs there on the first model in its list on the roster's environment, in full access. **Open** jumps to it, and **Unlink** stops treating it as the Team thread without deleting it.

Ask the Lead for something and it hands parts of the work to members. Each member's task shows in the thread as a delegated task card and runs on the member's current model, falling back down its list past the reserve. A task can run in another project, so the Lead can send a Builder to work in a repository. When a member finishes, its result wakes the Lead, which carries on from there. Members never get more access than the Team thread has.

When the Lead's turn started on its own, such as from a schedule, it can only hand work to members marked **Unattended**.

A task card in the thread names the member that took it. When the member's first model was past the reserve, the card also says which model it fell back from.

## Talk to a member

In the Team thread, a message with no `@` goes to the Lead. Type `@` and pick a member, such as `@builder`, or type the handle, and that member answers in the Team thread on its own model instead. You can mention several members in one message; they answer one after another.

Because you picked the member yourself, the reserve does not apply: it runs on the first model in its list that is not fully used up. If every model in its list is used up, the message is not sent and the composer says so.

The header of the Team thread shows one chip per member with the usage left on the model it would run now, and a badge:

- **working:** the app would pick this member for its own work.
- **reserve:** past the reserve, so only your `@` reaches it.
- **unknown:** the provider reports no limits, so there is no number to show.

## Schedules

A scheduled task can run as a team member. In **Settings → Scheduled tasks**, pick a **Team member** in the task form; the list appears once the Team thread exists and shows only members marked **Unattended**. The task then fires into the Team thread on that member's current model, with the reserve applied, and sends nothing if the member has been unmarked or has no model left. The run's error says why.

## Project teams

For bigger work in one repository, the Lead can start a project team: it hands the task to the Lead member as a project lead in that project. The project lead splits the work among members, who run in the same project, and reports back to the Lead when they finish. The Lead hears from a project lead more than once: when it hands work out, and again with its report.

A project lead can only assign work in its own project, and its members cannot assign work at all.

Only the Lead in the Team thread can assign work. To talk to a member yourself, mention it with `@`.

## Run local models on another computer

A member's list can include models on another computer you have linked, such as a PC that runs local models. The Team stays on your usual computer, and work assigned to that member runs on the other one.

1. Install [Ollama](https://ollama.com/download) on the computer that will run the models. Start Ollama and download a local model, for example `ollama pull qwen3:8b`. With LM Studio, download a model and start its local server.
2. Install [OpenCode](https://opencode.ai/docs/) on that computer. Open `/models` in OpenCode and confirm your Ollama or LM Studio model appears. See [OpenCode's local model setup](https://opencode.ai/docs/models/#local) for custom ports and model discovery.
3. Run a nabilcode server on that computer. In its **Settings → Providers**, [add OpenCode from the ACP Registry](./providers-acp.md#add-an-agent). To use your installed executable, set **Executable override**. Confirm that the model appears in the nabilcode model picker.
4. [Connect the client to that computer and link the two environments](./remote-access.md#link-another-environment), with an access level other than read-only. The same project needs to exist on both computers, cloned from the same repository.
5. On your usual computer, open **Settings → Team**. Connect the client to the linked environment to load its model list, then edit the **Runner**: add a model row, choose the linked environment, and pick its local model. **Add suggested team** can also pick up its local models. Put a free cloud model you have access to below it, and enable **Unattended** for background assignments.

When the Lead assigns work to that member, the task starts in the project on the other computer and its card in the Team thread says where it runs. The result comes back to the Lead like any other member's. The ledger, the dashboard and Telegram's `/status` name the computer for those tasks. Usage limits on the other computer are not known here, so its models are not held back by the reserve.

Work there runs in that project's checkout, so the Lead cannot ask for a separate worktree, and a project lead always runs on your usual computer. A member's task there can be cancelled or reassigned from the Team thread; to follow up on a finished one, use its thread on that computer.

That computer treats work the Team hands it as unattended and from an untrusted source, so its autonomy settings, such as quiet hours and daily limits, apply. If it runs an older nabilcode version that cannot do that, the Team does not send it work that started on its own or from untrusted input.

If the other computer is asleep or offline when the work is assigned, the Team uses the next model in the member's list instead. Once a task is handed to that computer, retrying the same request never starts it again elsewhere. If that computer refuses to start the task, the Lead sees why and can assign it again.

## Who's doing what

The team keeps no separate task list: it reads the Team thread's tasks, and anything under them, as they are. That gives three groups: **needs you** (an approval or question is waiting), **in flight** (running or queued, with the member, model and project), and **done** in the last 24 hours (completed, failed or cancelled, with the start of the result).

- **Lead:** each turn in the Team thread starts with a short summary of the ledger, left out when it is empty. `t3_team_ledger` returns the full lists.
- **Dashboard:** a Team section lists what needs you and what is in flight, each linking to its thread. It appears when there is something to show.
- **Telegram:** while your Telegram thread is the Team thread, `/status` answers with the ledger instead of the thread’s status.

### Change a task or record a decision

Ask the Lead to cancel a task, reopen it with a follow-up, or reassign its brief to another member. A reopened task runs in the same child thread. A reassignment checks the new member's availability, stops the old task, and starts a new one in the same project. The ledger shows the new work in flight and keeps the prior outcome in its recent history.

The Lead can use `t3_team_task` for these actions. Project leads can manage the tasks they assigned in their own project. Both can record a short decision as a note in the Team thread. The ledger shows recent decisions from the last 24 hours, including in the Lead's summary and Telegram's `/status`.

When Cabinet is enabled and has a token that works with its MCP endpoint, a completed team task with a result can create one memory proposal containing the task title and a short result excerpt. Review it in Cabinet's proposals before it becomes memory.

## Autonomy

Open **Settings → Autonomy** to answer approval requests, see recent agent activity, and set limits on unattended work. T3 asks before an agent deletes a project or scheduled task through a T3 tool, or sends an email through [Gmail](gmail.md). You can answer in the app from a device with permission to manage the environment's settings, or from a linked Telegram account. In Telegram, `/audit` shows recent approvals and actions.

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
