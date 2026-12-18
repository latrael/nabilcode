# Cabinet

Cabinet is a separate local app that holds your notes, documents and a short profile of how you work. nabilcode connects to it so agents can use that library.

Turn it on in **Settings → Cabinet**, set the base URL (use `127.0.0.1` rather than `localhost`) and add a token. The sidebar footer shows whether Cabinet is connected. Everything else in that page, including the agent token and MCP transport, is under **Advanced**.

## What agents get

- **Your profile.** With **Include my profile in new threads** on, each new thread starts with the short profile from your Cabinet. Nothing else from Cabinet is added to a thread automatically.
- **Search on demand.** Agents get Cabinet's tools, so they search and read your notes when a task needs them. Mention a note in the composer with `@` to point an agent at it.

## Save to Cabinet

While Cabinet is on, each message has a **Save to Cabinet** action that files its text as a note, titled after the thread. Right-click a web link in a message and choose **Save link to Cabinet** to keep the link. If the thread's project is linked to a Cabinet project, the note is added to it. A message confirms the save or says why it failed.
