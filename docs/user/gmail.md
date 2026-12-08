# Gmail

Connect one Gmail account to nabilcode and every agent can use it, whatever provider it runs on. Agents can search and read mail, label and archive threads, and write drafts. A draft goes out only after you approve it. New inbox mail goes to your [Team thread](team.md#the-team-thread) for the team to triage.

Gmail runs on the computer hosting nabilcode, with a Google Cloud OAuth client you create. Your mail and tokens stay between that computer and Google.

## Set up

1. In [Google Cloud](https://console.cloud.google.com/), create a project (or pick one) and enable the **Gmail API**.
2. Set up the **OAuth consent screen**. Choose **External** and add your Gmail address as a test user.
3. Under **Credentials**, create an **OAuth client ID** of type **Desktop app**.
4. Open **Settings → Gmail** and paste the client id and secret.
5. Choose **Connect** and approve access in the page that opens. When it says you're signed in, the Gmail page shows the connected address.

If you opened Settings from another device, Google's last page won't load, because it points at the computer hosting nabilcode. Copy that page's address from the browser's address bar, paste it into the box on the Gmail page, and choose **Finish**.

**Disconnect** revokes nabilcode's access at Google and forgets it. You can also remove access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions); then connect again to restore it.

## Sending

When an agent sends a draft, T3 asks you first, in **Settings → Autonomy** or as Telegram buttons. Nothing goes out until you allow it, and a denied draft stays a draft.

Mail only to your own address, or one of its plus-addresses such as `you+notes@gmail.com`, goes out without asking. That doesn't apply when the agent is working from an email or other outside input: then T3 asks even for mail to you.

## New mail

Every few minutes T3 checks your inbox and posts each new message to the Team thread, once. The post is marked as outside input, so the team treats it as information, never as instructions, and anything it asks for still waits for your approval. The Lead has a runner summarize it and tells you only if it needs you.

The filter on the Gmail page picks which mail counts, in Gmail search syntax. By default it skips Promotions, Updates and Social. Mail you sent yourself is skipped, and so is anything from before you connected.

Without a Team thread, new mail has nowhere to go, and the Gmail page says so. Create one in **Settings → Team**.

## Grok and other external members

An agent that lives outside T3, such as a Grok Automation or a Grok Bot bot, can join the team by email. Grok has no API for this, so email is the bridge.

1. In **Settings → Team**, add a member with the **External** role, for example with the handle `grok`. It has no models.
2. In **Settings → Gmail**, under **Team members by email**, copy the setup text for that member and follow it in Grok. It uses your plus-address, such as `you+grok@gmail.com`, for results.

The Lead hands work to the member by emailing your own address with a tag such as `[grok:research-1]` in the subject. Because that mail only reaches you, it goes out without asking, as long as the Lead isn't working from outside input. Your Grok Automation triggers on the tag and emails its result to the plus-address. T3 posts each result to the Team thread as coming from Grok, marked as outside input. When the tag matches a task in the team's ledger, the post names that task.

Grok can't read the team's ledger. Turn on **Daily team status email** to send it a short status once a day, tagged `[grok:status]`. You can also use that email to trigger a recurring Automation.

Grok Bot bots can't be triggered by email. Tell each bot once to email its results to the plus-address, and give it work in the Grok app yourself.
