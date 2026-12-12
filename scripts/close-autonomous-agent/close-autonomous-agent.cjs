// Closes and locks issues and pull requests a maintainer labeled as created by
// an autonomous agent, with a comment citing the Open Home Foundation AI
// policy. The bot does the closing, so the author has no maintainer to answer
// to, and the lock stops further comments from anyone without write access.

const MARKER = "<!-- esphome/workflows:close-autonomous-agent -->";
const POLICY_URL = "https://contributors.home-assistant.io/start/ai-policy/";
const COMMENT = [
  MARKER,
  `Closing under the [Open Home Foundation AI policy](${POLICY_URL}), which applies to ESPHome: ` +
    "we do not accept issues or pull requests created by autonomous agents.",
].join("\n");

// Numbers of the labeled items still to handle: open, or closed but not yet
// locked. Only maintainers can add labels, so the label alone is the trigger.
async function findItems({ github, context, label }) {
  const items = await github.paginate(github.rest.issues.listForRepo, {
    ...context.repo,
    labels: label,
    state: "all",
    per_page: 100,
  });
  return items.filter((item) => item.state === "open" || !item.locked).map((item) => item.number);
}

async function closeAutonomousAgent({ github, core, context, number, botLogin, label }) {
  // The login of the account the token comments as, e.g. esphomebot[bot].
  if (!botLogin) throw new Error("botLogin is required.");
  const { owner, repo } = context.repo;
  const ref = { owner, repo, issue_number: number };
  // Read again: a maintainer may have removed the label since the search.
  const { data: item } = await github.rest.issues.get(ref);
  if (!item.labels.some((l) => (typeof l === "string" ? l : l.name) === label)) {
    core.info(`#${number} no longer has the ${label} label; skipping.`);
    return;
  }

  // Only a comment by this workflow's account counts, so the author cannot
  // plant the marker to suppress it.
  let commented = false;
  await github.paginate(github.rest.issues.listComments, { ...ref, per_page: 100 }, (response, done) => {
    if (response.data.some((c) => c.user?.login === botLogin && c.body?.includes(MARKER))) {
      commented = true;
      done();
    }
    return [];
  });
  if (!commented) await github.rest.issues.createComment({ ...ref, body: COMMENT });

  if (item.state === "open") {
    // state_reason only applies to issues; a pull request is just closed.
    const reason = item.pull_request ? {} : { state_reason: "not_planned" };
    await github.rest.issues.update({ ...ref, state: "closed", ...reason });
  }
  if (!item.locked) await github.rest.issues.lock({ ...ref, lock_reason: "spam" });
  core.info(`Closed and locked #${number}.`);
}

module.exports = { findItems, closeAutonomousAgent, COMMENT, MARKER };
