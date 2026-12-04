// Comments on and closes an open pull request whose head is a branch of a
// fork named like a protected branch of this repository (by default its
// default branch). Working on that branch in a fork makes the fork diverge
// from upstream and makes collaboration awkward, so the contributor is asked
// to use a feature branch instead.

const MARKER = "<!-- esphome/workflows:close-pr-from-fork-default-branch -->";
// Releases up to 2026.12.0 commented with GITHUB_TOKEN. Their marker comments
// still count, so a pull request reopened after one is not commented on twice.
const LEGACY_AUTHOR = "github-actions[bot]";

// Branch names separated by newlines and/or commas.
function parseBranches(text) {
  return text
    .split(/[\n,]/)
    .map((branch) => branch.trim())
    .filter((branch) => branch !== "");
}

function buildComment({
  owner,
  repo,
  author,
  headRef,
  headRepo,
  baseRef,
  defaultBranch,
  exampleBranch = "",
  branchNote = "",
}) {
  const example = exampleBranch || "my-feature-branch";
  const backup = `${headRef}-backup`;
  const intro =
    headRef === defaultBranch
      ? "is the same name as this repository's default branch"
      : "is the name of a protected branch of this repository";
  const note = branchNote.trim() ? ` ${branchNote.trim()}` : "";
  return [
    MARKER,
    `Hi @${author}, thanks for opening a pull request! :tada:`,
    "",
    `It looks like this PR was opened from the \`${headRef}\` branch of your fork (\`${headRepo}\`), which ${intro}.${note} Working directly on \`${headRef}\` in your fork causes a few problems:`,
    "",
    `- Your fork's \`${headRef}\` branch will permanently diverge from \`${owner}/${repo}:${headRef}\`, making it hard to keep your fork up to date.`,
    `- Any additional commits you push to \`${headRef}\` will be added to this PR, so you can't easily work on multiple changes at once.`,
    `- Pushing maintainer fixes to your branch is awkward, since it means committing directly to your fork's \`${headRef}\` branch.`,
    `- It makes local collaboration painful: \`${headRef}\` in a checkout becomes ambiguous between upstream and your fork, and maintainers end up with naming collisions when fetching your branch.`,
    "",
    "Please re-open this as a new PR from a dedicated feature branch. The usual flow looks like:",
    "",
    "```bash",
    "# Keep a copy of your work (commit or stash any uncommitted changes first)",
    `git checkout ${headRef}`,
    `git branch ${backup}`,
    "",
    `# Make sure your fork's ${headRef} is up to date with upstream`,
    `git remote add upstream https://github.com/${owner}/${repo}.git  # if you haven't already`,
    "git fetch upstream",
    `git reset --hard upstream/${headRef}`,
    `git push --force-with-lease origin ${headRef}`,
    "",
    "# Create a new branch for your change and cherry-pick your commits from the copy",
    `git checkout -b ${example} upstream/${baseRef}`,
    `git cherry-pick upstream/${headRef}..${backup}`,
    `git push origin ${example}`,
    "```",
    "",
    `Then open a new pull request from \`${example}\` into \`${owner}/${repo}:${baseRef}\`.`,
    "",
    "Closing this PR for now - sorry for the friction, and thanks again for contributing! :heart:",
  ].join("\n");
}

// The pull request, freshly read, when it should be closed; null otherwise.
// Every rule that skips a pull request must be settled from reads alone: a
// write bumps updated_at and would keep the pull request in the hourly sweep.
async function checkPullRequest({
  github,
  core,
  context,
  prNumber,
  branches = "",
  exemptLabel = "",
}) {
  const { owner, repo } = context.repo;
  const { data: pull } = await github.rest.pulls.get({
    owner,
    repo,
    pull_number: prNumber,
  });
  if (pull.state !== "open") {
    core.info(`#${prNumber} is not open; skipping.`);
    return null;
  }
  if (!pull.head.repo) {
    core.info(`#${prNumber} comes from a deleted fork; skipping.`);
    return null;
  }
  if (pull.head.repo.id === pull.base.repo.id) {
    core.info(`#${prNumber} is not from a fork; skipping.`);
    return null;
  }
  const defaultBranch = pull.base.repo.default_branch;
  const rejected = parseBranches(branches);
  if (rejected.length === 0) rejected.push(defaultBranch);
  if (!rejected.includes(pull.head.ref)) {
    core.info(
      `#${prNumber} is from the fork branch ${pull.head.ref}, which is not one of ${rejected.join(", ")}; skipping.`
    );
    return null;
  }
  if (exemptLabel && pull.labels.some((label) => label.name === exemptLabel)) {
    core.info(`#${prNumber} has the ${exemptLabel} label; skipping.`);
    return null;
  }
  return pull;
}

// Whether to comment and close as the GitHub App. Both its client id and its
// private key are needed; without them the run uses GITHUB_TOKEN, and with only
// one of them it warns, since that is a caller misconfiguration.
function useApp({ core, clientId = "", hasKey = false }) {
  if (clientId && hasKey) return true;
  if (clientId || hasKey) {
    core.warning(
      "Only one of app-client-id and ESPHOME_GITHUB_APP_PRIVATE_KEY is set; " +
        "commenting and closing with GITHUB_TOKEN instead of the app."
    );
  }
  return false;
}

async function closePrFromForkDefaultBranch({
  github,
  core,
  context,
  prNumber,
  botLogin,
  branches = "",
  exemptLabel = "",
  exampleBranch = "",
  branchNote = "",
}) {
  // The login of the account the token comments as, e.g. esphomebot[bot].
  if (!botLogin) throw new Error("botLogin is required.");
  const { owner, repo } = context.repo;
  // Read again with this token: the pull request may have changed since a
  // check made with another.
  const pull = await checkPullRequest({
    github,
    core,
    context,
    prNumber,
    branches,
    exemptLabel,
  });
  if (!pull) return;
  const defaultBranch = pull.base.repo.default_branch;

  // Only a comment by this workflow's account counts, so a contributor cannot
  // plant the marker to suppress it.
  const authors = new Set([botLogin, LEGACY_AUTHOR]);
  let commented = false;
  await github.paginate(
    github.rest.issues.listComments,
    { owner, repo, issue_number: prNumber, per_page: 100 },
    (response, done) => {
      if (
        response.data.some(
          (comment) =>
            authors.has(comment.user?.login) && comment.body?.includes(MARKER)
        )
      ) {
        commented = true;
        done();
      }
      return [];
    }
  );
  if (commented) {
    core.info(`#${prNumber} already has the explanation comment.`);
  } else {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: prNumber,
      body: buildComment({
        owner,
        repo,
        author: pull.user.login,
        headRef: pull.head.ref,
        headRepo: pull.head.repo.full_name,
        baseRef: pull.base.ref,
        defaultBranch,
        exampleBranch,
        branchNote,
      }),
    });
  }
  await github.rest.pulls.update({
    owner,
    repo,
    pull_number: prNumber,
    state: "closed",
  });
  core.info(`Closed #${prNumber} from the ${pull.head.ref} branch of ${pull.head.repo.full_name}.`);
}

module.exports = {
  checkPullRequest,
  closePrFromForkDefaultBranch,
  useApp,
  buildComment,
  parseBranches,
  MARKER,
};
