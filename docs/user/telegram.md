# Telegram

Talk to one of your threads from Telegram. Messages you send go to the thread's agent, replies come back to the chat, and approval requests arrive as buttons you tap.

Telegram runs on the computer hosting nabilcode. It stops while that computer sleeps or nabilcode is not running.

## Set up

1. In Telegram, message @BotFather, create a bot, and copy its token.
2. Open **Settings → Telegram**, paste the token, and turn Telegram on.
3. Choose **Get link code**. It shows a command such as `/link 123456`.
4. In a private chat with your bot, send that command. Your account appears under **Linked accounts**, and the code is used up. A wrong code also cancels it, so get a new one if you mistype.
5. Send `/threads` to the bot and pick the thread it should talk to. `/status` shows the current one.

When the bot talks to your [Team thread](team.md#the-team-thread), it sends every answer the Lead gives, including the ones after members finish, not only replies to your Telegram messages.

Only linked accounts can use the bot. Remove an account from **Linked accounts** to cut off its access. **Unlink chat** stops Telegram from reaching the thread until you pick one again.

## Voice notes

Send a voice note and the bot replies with what it heard, then sends that text to the thread like a typed message. Voice notes can be up to 5 minutes long.

The computer hosting nabilcode transcribes voice notes with its local voice model, so the audio never leaves it. Download the model in **Settings → Voice** before you send voice notes. Audio files sent as music or documents are not transcribed.

## Messages from agents

Agents can message you on Telegram when something needs your attention away from the computer, such as a long task finishing or a question only you can answer. These messages go to every linked account. Ask an agent to message you on Telegram when it is done, or put that in a scheduled task.
