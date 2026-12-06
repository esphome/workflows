'use strict';

// Hidden marker appended to the conflict review (and comment), so
// dismissConflictReviews only touches its own reviews and not the
// other request-changes reviews the same App submits
const CONFLICT_MARKER = '<!-- esphome-stale:merge-conflicts -->';

async function removeLabel(ctx, item, name) {
  await ctx.github.rest.issues.removeLabel({
    owner: ctx.owner,
    repo: ctx.repo,
    issue_number: item.number,
    name,
  });
}

async function addLabel(ctx, item, name) {
  await ctx.github.rest.issues.addLabels({
    owner: ctx.owner,
    repo: ctx.repo,
    issue_number: item.number,
    labels: [name],
  });
}

async function markStale(ctx, item, body) {
  // Comment before labeling: if the comment fails the item is
  // retried next run, instead of a labeled-but-unwarned item
  // being closed later without explanation
  await ctx.github.rest.issues.createComment({
    owner: ctx.owner,
    repo: ctx.repo,
    issue_number: item.number,
    body,
  });
  await addLabel(ctx, item, ctx.config.staleLabel);
}

// A request-changes review, so a conflicting PR shows as blocked
// in the PR list. GitHub refuses one on the App's own PRs, so
// those get a plain comment instead.
async function requestConflictChanges(ctx, item) {
  const body = `${ctx.config.conflictPrMessage}\n\n${CONFLICT_MARKER}`;
  if (item.user?.login === ctx.config.botLogin) {
    await ctx.github.rest.issues.createComment({
      owner: ctx.owner,
      repo: ctx.repo,
      issue_number: item.number,
      body,
    });
    return;
  }
  await ctx.github.rest.pulls.createReview({
    owner: ctx.owner,
    repo: ctx.repo,
    pull_number: item.number,
    event: 'REQUEST_CHANGES',
    body,
  });
}

function normalise(text) {
  return (text ?? '').replace(/\r\n/g, '\n').trim();
}

// A conflict review this script submitted: the bot's, still
// requesting changes, and carrying the marker. Reviews from releases
// before the marker existed are matched by a body equal to the
// configured message, so PRs labelled then are not left blocked. An
// empty message never matches, or it would match every empty review.
function isConflictReview(ctx, review) {
  if (review.user?.login !== ctx.config.botLogin || review.state !== 'CHANGES_REQUESTED') return false;
  const body = normalise(review.body);
  if (body.includes(CONFLICT_MARKER)) return true;
  const legacy = normalise(ctx.config.conflictPrMessage);
  return legacy !== '' && body === legacy;
}

// Dismiss the reviews requestConflictChanges submitted, so a PR
// is not left blocked once it is mergeable. Called before the
// conflict label is removed: if a dismissal fails the PR keeps
// the label and is retried next run, rather than keeping the
// review forever.
async function dismissConflictReviews(ctx, item) {
  const reviews = await ctx.github.paginate(ctx.github.rest.pulls.listReviews, {
    owner: ctx.owner,
    repo: ctx.repo,
    pull_number: item.number,
    per_page: 100,
  });
  for (const review of reviews) {
    if (!isConflictReview(ctx, review)) continue;
    await ctx.github.rest.pulls.dismissReview({
      owner: ctx.owner,
      repo: ctx.repo,
      pull_number: item.number,
      review_id: review.id,
      message: 'The merge conflicts have been resolved.',
    });
  }
}

async function closeItem(ctx, item, isPr) {
  const update = {
    owner: ctx.owner,
    repo: ctx.repo,
    issue_number: item.number,
    state: 'closed',
  };
  // Issues support a close reason; PRs do not
  if (!isPr) {
    update.state_reason = 'not_planned';
  }
  await ctx.github.rest.issues.update(update);
}

module.exports = {
  CONFLICT_MARKER,
  removeLabel,
  addLabel,
  markStale,
  requestConflictChanges,
  dismissConflictReviews,
  closeItem,
};
