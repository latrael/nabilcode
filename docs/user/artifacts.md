# Artifacts

Artifacts are the files an agent makes for you that nabilcode can show: PDFs, HTML pages, Word, Excel and PowerPoint files, Markdown, Mermaid diagrams, CSV tables, and images.

## Where they're saved

A chat without a project works in its own folder inside the General folder, `~/Code/artifacts` unless you change it in **Settings → Threads → General folder**. Each chat gets a folder named after its date and topic, so what it makes stays together.

In a project thread, agents save documents inside the project, preferably in an `artifacts/` folder. If the project is a Git repository, consider adding `artifacts/` to its `.gitignore`.

## Cards and the artifact pane

When a reply finishes with new or changed files, a card for each one appears under it. Click a card to open the file in the pane on the right. The first file of a reply opens there on its own, unless you closed the pane yourself earlier in that thread. Opening the pane again turns that back on.

Each file you open gets its own tab. Above the file you can open it in its default app, show it in Finder (or your system's file manager), copy its path, or make the pane full screen. Opening and revealing files need the app or a server on the same machine as the files.

## The Artifacts library

**Artifacts**, under **Library** in the sidebar, lists what your chats made, newest first, grouped by chat, plus files from project threads you've opened since nabilcode started. Use the type filters to narrow the list, and click a file to open it in its thread's pane.

## What shows up as a card

Cards come from the file edits an agent reports. Claude, Codex and Antigravity all report files they write with their own file tools. A file made only by a command, such as a script that writes a PDF, isn't reported by any provider, so it gets no card. It still appears in the library when it's in a chat's folder.

Markdown edits in a code project, like a README change, don't get cards unless the file is new or sits in an `artifacts/` folder.
