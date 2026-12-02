// Which open pull requests should this run look at? The caller was started by
// the "PR event" doorbell (workflow_run), the hourly sweep (schedule) or by
// hand (workflow_dispatch).
async function findPullRequests({ github, context, prNumber }) {
  if (context.eventName === "workflow_dispatch") return [Number(prNumber)];
  const open = await github.paginate(github.rest.pulls.list, {
    ...context.repo,
    state: "open",
    sort: "updated",
    direction: "desc",
    per_page: 100,
  });
  if (context.eventName === "workflow_run") {
    // A fork's run does not name its pull request, so match the head
    // repository and the exact commit.
    const run = context.payload.workflow_run;
    return open
      .filter(
        (pr) =>
          pr.head.sha === run.head_sha &&
          pr.head.repo?.id === run.head_repository.id
      )
      .map((pr) => pr.number);
  }
  // Scheduled: everything touched in the last two hours.
  const since = Date.now() - 2 * 60 * 60 * 1000;
  return open
    .filter((pr) => Date.parse(pr.updated_at) >= since)
    .map((pr) => pr.number);
}

module.exports = { findPullRequests };
