// Comments on, closes and locks issues and pull requests labeled as created by
// an autonomous agent, citing the Open Home Foundation AI policy.

const LABEL = "autonomous-agent";
const MARKER = "<!-- esphome/workflows:close-autonomous-agent -->";
const COMMENT = [
  MARKER,
  "Closing under the [Open Home Foundation AI policy](https://contributors.home-assistant.io/start/ai-policy/), " +
    "which applies to ESPHome: we do not accept issues or pull requests created by autonomous agents.",
].join("\n");
// Accounts the comment may come from: the esphomebot app and GITHUB_TOKEN's
// account. A marker from either counts, so switching between them never
// repeats the comment.
const TRUSTED_AUTHORS = ["esphomebot[bot]", "github-actions[bot]"];

// The item the event named, or for a sweep every labeled item that is still
// open or unlocked.
async function findItems({ github, context, number = "" }) {
  if (number) return [Number(number)];
  const items = await github.paginate(github.rest.issues.listForRepo, {
    ...context.repo,
    labels: LABEL,
    state: "all",
    per_page: 100,
  });
  return items.filter((item) => item.state === "open" || !item.locked).map((item) => item.number);
}

async function closeAutonomousAgent({ github, core, context, number, botLogin }) {
  const ref = { ...context.repo, issue_number: number };
  // Read again: a maintainer may have removed the label since the event.
  const { data: item } = await github.rest.issues.get(ref);
  if (!item.labels.some((label) => label.name === LABEL)) {
    core.info(`#${number} does not have the ${LABEL} label; skipping.`);
    return;
  }

  // Only this workflow's accounts count, so the author cannot plant the marker.
  const authors = new Set([botLogin, ...TRUSTED_AUTHORS]);
  const comments = await github.paginate(github.rest.issues.listComments, { ...ref, per_page: 100 });
  const needsComment = !comments.some((c) => authors.has(c.user?.login) && c.body?.includes(MARKER));
  let locked = item.locked;
  if (needsComment && locked) {
    // GITHUB_TOKEN cannot comment on a locked item; the finally below locks it again.
    await github.rest.issues.unlock(ref);
    locked = false;
  }
  try {
    if (needsComment) await github.rest.issues.createComment({ ...ref, body: COMMENT });
    if (item.state === "open") {
      // state_reason only applies to issues; a pull request is just closed.
      const reason = item.pull_request ? {} : { state_reason: "not_planned" };
      await github.rest.issues.update({ ...ref, state: "closed", ...reason });
    }
  } finally {
    if (!locked) await github.rest.issues.lock({ ...ref, lock_reason: "spam" });
  }
  core.info(`Closed and locked #${number}.`);
}

// Handles every item even when one fails, so one broken item cannot block the
// rest of a sweep on every run; the run still fails at the end.
async function closeAll({ github, core, context, numbers, botLogin }) {
  let failed = 0;
  for (const number of numbers) {
    try {
      await closeAutonomousAgent({ github, core, context, number, botLogin });
    } catch (error) {
      failed++;
      core.error(`#${number}: ${error.message}`);
    }
  }
  if (failed) core.setFailed(`${failed} of ${numbers.length} items could not be closed and locked.`);
}

module.exports = { findItems, closeAutonomousAgent, closeAll, COMMENT, LABEL, MARKER };
