'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const actions = require('../actions');
const {createFake, review} = require('./fake-github');
const {makeCtx} = require('./harness');

const MARKED = `pr conflict\n\n${actions.CONFLICT_MARKER}`;

test('removeLabel and addLabel call the label endpoints', async () => {
  const fake = createFake();
  const ctx = makeCtx(fake);
  await actions.removeLabel(ctx, {number: 4}, 'stale');
  await actions.addLabel(ctx, {number: 4}, 'needs-rebase');
  assert.deepEqual(fake.writes(), [
    {name: 'rest.issues.removeLabel', params: {owner: 'o', repo: 'r', issue_number: 4, name: 'stale'}},
    {name: 'rest.issues.addLabels', params: {owner: 'o', repo: 'r', issue_number: 4, labels: ['needs-rebase']}},
  ]);
});

test('markStale comments before labelling', async () => {
  const fake = createFake();
  await actions.markStale(makeCtx(fake), {number: 5}, 'hello');
  assert.deepEqual(fake.writes().map(c => c.name), ['rest.issues.createComment', 'rest.issues.addLabels']);
  assert.equal(fake.writes()[0].params.body, 'hello');
  assert.deepEqual(fake.writes()[1].params.labels, ['stale']);
});

test('markStale does not label when the comment fails', async () => {
  const fake = createFake();
  fake.fail('rest.issues.createComment', new Error('boom'));
  await assert.rejects(actions.markStale(makeCtx(fake), {number: 5}, 'hello'), /boom/);
  assert.equal(fake.count('rest.issues.addLabels'), 0);
});

test('requestConflictChanges submits a review for other authors', async () => {
  const fake = createFake();
  await actions.requestConflictChanges(makeCtx(fake), {number: 6, user: {login: 'alice'}});
  assert.deepEqual(fake.writes(), [{
    name: 'rest.pulls.createReview',
    params: {owner: 'o', repo: 'r', pull_number: 6, event: 'REQUEST_CHANGES', body: MARKED},
  }]);
});

test('requestConflictChanges tolerates a missing author', async () => {
  const fake = createFake();
  await actions.requestConflictChanges(makeCtx(fake), {number: 6});
  assert.equal(fake.count('rest.pulls.createReview'), 1);
});

test('requestConflictChanges comments on the bot\'s own PRs', async () => {
  const fake = createFake();
  await actions.requestConflictChanges(makeCtx(fake), {number: 6, user: {login: 'esphome[bot]'}});
  assert.deepEqual(fake.writes(), [{
    name: 'rest.issues.createComment',
    params: {owner: 'o', repo: 'r', issue_number: 6, body: MARKED},
  }]);
});

test('dismissConflictReviews only dismisses the bot\'s own CHANGES_REQUESTED conflict reviews', async () => {
  const fake = createFake({
    reviews: {
      7: [
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 1, body: MARKED},
        {...review('esphome[bot]', 'DISMISSED'), id: 2, body: MARKED},
        {...review('alice', 'CHANGES_REQUESTED'), id: 3, body: MARKED},
        {id: 4, state: 'CHANGES_REQUESTED', body: MARKED},
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 5, body: '<!-- device-config-validation -->\nfailed'},
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 6},
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 7, body: `other\r\n\r\n${actions.CONFLICT_MARKER}\r\n`},
      ],
    },
  });
  await actions.dismissConflictReviews(makeCtx(fake), {number: 7});
  assert.deepEqual(fake.writes().map(c => c.params.review_id), [1, 7]);
  assert.equal(fake.writes()[0].params.message, 'The merge conflicts have been resolved.');
});

test('dismissConflictReviews dismisses unmarked reviews equal to the configured message', async () => {
  const fake = createFake({
    reviews: {
      7: [
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 1, body: 'pr conflict'},
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 2, body: ' pr conflict\r\n'},
        {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 3, body: 'pr conflict, and more'},
        {...review('alice', 'CHANGES_REQUESTED'), id: 4, body: 'pr conflict'},
      ],
    },
  });
  await actions.dismissConflictReviews(makeCtx(fake), {number: 7});
  assert.deepEqual(fake.writes().map(c => c.params.review_id), [1, 2]);
});

test('dismissConflictReviews never matches an empty review to an empty message', async () => {
  for (const message of ['', '  ', undefined]) {
    const fake = createFake({
      reviews: {
        7: [
          {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 1, body: ''},
          {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 2},
          {...review('esphome[bot]', 'CHANGES_REQUESTED'), id: 3, body: MARKED},
        ],
      },
    });
    await actions.dismissConflictReviews(makeCtx(fake, {STALE_CONFLICT_PR_MESSAGE: message}), {number: 7});
    assert.deepEqual(fake.writes().map(c => c.params.review_id), [3], `message ${JSON.stringify(message)}`);
  }
});

test('closeItem gives issues a close reason and PRs none', async () => {
  const fake = createFake();
  const ctx = makeCtx(fake);
  await actions.closeItem(ctx, {number: 8}, false);
  await actions.closeItem(ctx, {number: 9}, true);
  assert.deepEqual(fake.writes().map(c => c.params), [
    {owner: 'o', repo: 'r', issue_number: 8, state: 'closed', state_reason: 'not_planned'},
    {owner: 'o', repo: 'r', issue_number: 9, state: 'closed'},
  ]);
});
