import { plusAddress } from "@t3tools/contracts";

/** What the owner sets up in Grok so an external member trades email with the team. */
export function externalMemberSetup(memberId: string, owner: string): string {
  const results = plusAddress(owner, memberId);
  return [
    "Grok Automation",
    "1. Create an Automation with an email trigger:",
    `   - From: ${owner}`,
    `   - To: ${owner}`,
    `   - Subject contains: [${memberId}:`,
    `2. Task: do what the email asks. Report by email to ${results}, keeping the [${memberId}:...] tag from the subject.`,
    `3. Optional: a daily team status arrives with "[${memberId}:status]" in the subject. Use it as context, or as the trigger for a recurring Automation.`,
    "",
    "Grok Bot bots: tell each bot once:",
    `"When you finish a task, email the result to ${results}. If the task came with a [${memberId}:<task>] tag, start the subject with it."`,
  ].join("\n");
}
