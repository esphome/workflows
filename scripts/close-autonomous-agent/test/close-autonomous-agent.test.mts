import assert from "node:assert/strict";
import { describe, it } from "node:test";

type Module = {
  findItems: (args: Record<string, unknown>) => Promise<number[]>;
  closeAutonomousAgent: (args: Record<string, unknown>) => Promise<void>;
  closeAll: (args: Record<string, unknown>) => Promise<void>;
  COMMENT: string;
  LABEL: string;
  MARKER: string;
};

const { findItems, closeAutonomousAgent, closeAll, COMMENT, LABEL, MARKER } = (
  (await import("../close-autonomous-agent.cjs")) as { default: Module }
).default;

const REPO = { owner: "esphome", repo: "esphome" };
const BOT = "esphomebot[bot]";
const context = { repo: REPO };
const ref = { ...REPO, issue_number: 7 };

type Comment = { user?: { login: string }; body?: string };
type Call = { name: string; args: Record<string, unknown> };

async function run(
  opts: { item?: Record<string, unknown>; comments?: Comment[]; botLogin?: string; commentError?: boolean } = {}
) {
  const calls: Call[] = [];
  const infos: string[] = [];
  const listComments = () => {};
  const item = { number: 7, state: "open", locked: false, labels: [{ name: LABEL }], ...opts.item };
  const record = (name: string) => async (args: Record<string, unknown>) => void calls.push({ name, args });
  const github = {
    paginate: async (fn: unknown, args: Record<string, unknown>) => {
      assert.equal(fn, listComments);
      assert.deepEqual(args, { ...ref, per_page: 100 });
      calls.push({ name: "listComments", args });
      return opts.comments ?? [];
    },
    rest: {
      issues: {
        get: async (args: Record<string, unknown>) => {
          assert.deepEqual(args, ref);
          return { data: item };
        },
        listComments,
        createComment: async (args: Record<string, unknown>) => {
          calls.push({ name: "createComment", args });
          if (opts.commentError) throw new Error("comment failed");
        },
        update: record("update"),
        lock: record("lock"),
        unlock: record("unlock"),
      },
    },
  };
  const core = { info: (m: string) => void infos.push(m) };
  const done = closeAutonomousAgent({ github, core, context, number: 7, botLogin: opts.botLogin ?? BOT });
  const error = await done.then(
    () => null,
    (e: Error) => e
  );
  return { calls, names: calls.map((c) => c.name), infos, error };
}

describe("closeAutonomousAgent", () => {
  it("comments on, closes as not planned and locks an open issue", async () => {
    const { calls, infos } = await run();
    assert.deepEqual(calls.slice(1), [
      { name: "createComment", args: { ...ref, body: COMMENT } },
      { name: "update", args: { ...ref, state: "closed", state_reason: "not_planned" } },
      { name: "lock", args: { ...ref, lock_reason: "spam" } },
    ]);
    assert.deepEqual(infos, ["Closed and locked #7."]);
  });

  it("closes a pull request without a state reason", async () => {
    const { calls } = await run({ item: { pull_request: { url: "x" } } });
    assert.deepEqual(calls[2], { name: "update", args: { ...ref, state: "closed" } });
  });

  it("only locks an item a maintainer already closed", async () => {
    const { names } = await run({ item: { state: "closed" } });
    assert.deepEqual(names, ["listComments", "createComment", "lock"]);
  });

  it("only closes a locked item that already has the comment", async () => {
    const comments = [{ user: { login: BOT }, body: MARKER }];
    const { names } = await run({ item: { locked: true }, comments });
    assert.deepEqual(names, ["listComments", "update"]);
  });

  it("unlocks a locked item for the comment and locks it again", async () => {
    const { calls, names } = await run({ item: { locked: true } });
    assert.deepEqual(names, ["listComments", "unlock", "createComment", "update", "lock"]);
    assert.deepEqual(calls[1].args, ref);
  });

  it("locks the item again when the comment fails", async () => {
    const { names, error } = await run({ item: { locked: true }, commentError: true });
    assert.deepEqual(names, ["listComments", "unlock", "createComment", "lock"]);
    assert.equal(error?.message, "comment failed");
  });

  it("skips an item without the label, without reading comments", async () => {
    const { calls, infos } = await run({ item: { labels: [{ name: "bug" }] } });
    assert.deepEqual(calls, []);
    assert.deepEqual(infos, [`#7 does not have the ${LABEL} label; skipping.`]);
  });

  // Each account trusts the other's marker, so switching accounts never repeats the comment.
  for (const [botLogin, login] of [
    [BOT, BOT],
    [BOT, "github-actions[bot]"],
    ["github-actions[bot]", BOT],
    ["other-app[bot]", "other-app[bot]"],
  ]) {
    it(`does not comment again as ${botLogin} after a marker comment by ${login}`, async () => {
      const comments = [{ user: { login: "someone" }, body: "hello" }, {}, { user: { login }, body: `${MARKER}\nx` }];
      const { names } = await run({ comments, botLogin });
      assert.deepEqual(names, ["listComments", "update", "lock"]);
    });
  }

  it("ignores the marker in a comment by anyone else", async () => {
    const { names } = await run({ comments: [{ user: { login: "author" }, body: MARKER }] });
    assert.deepEqual(names, ["listComments", "createComment", "update", "lock"]);
  });
});

describe("findItems", () => {
  it("returns the event's item without listing", async () => {
    assert.deepEqual(await findItems({ github: {}, context, number: "12" }), [12]);
  });

  it("sweeps labeled items that are open or not yet locked", async () => {
    const listForRepo = () => {};
    const github = {
      paginate: async (fn: unknown, args: Record<string, unknown>) => {
        assert.equal(fn, listForRepo);
        assert.deepEqual(args, { ...REPO, labels: LABEL, state: "all", per_page: 100 });
        return [
          { number: 1, state: "open", locked: false },
          { number: 2, state: "open", locked: true },
          { number: 3, state: "closed", locked: false },
          { number: 4, state: "closed", locked: true },
        ];
      },
      rest: { issues: { listForRepo } },
    };
    assert.deepEqual(await findItems({ github, context }), [1, 2, 3]);
  });
});

describe("closeAll", () => {
  // Item 8 cannot be read; items 7 and 9 are handled normally.
  function makeGithub() {
    const done: number[] = [];
    const github = {
      paginate: async () => [],
      rest: {
        issues: {
          get: async ({ issue_number }: { issue_number: number }) => {
            if (issue_number === 8) throw new Error("Not Found");
            return { data: { state: "closed", locked: false, labels: [{ name: LABEL }] } };
          },
          listComments: () => {},
          createComment: async ({ issue_number }: { issue_number: number }) => void done.push(issue_number),
          lock: async () => {},
        },
      },
    };
    return { github, done };
  }

  it("handles the remaining items after one fails, then fails the run", async () => {
    const { github, done } = makeGithub();
    const errors: string[] = [];
    const failures: string[] = [];
    const core = {
      info: () => {},
      error: (m: string) => void errors.push(m),
      setFailed: (m: string) => void failures.push(m),
    };
    await closeAll({ github, core, context, numbers: [7, 8, 9], botLogin: BOT });
    assert.deepEqual(done, [7, 9]);
    assert.deepEqual(errors, ["#8: Not Found"]);
    assert.deepEqual(failures, ["1 of 3 items could not be closed and locked."]);
  });

  it("does not fail the run when every item succeeds", async () => {
    const { github, done } = makeGithub();
    const failures: string[] = [];
    const core = { info: () => {}, setFailed: (m: string) => void failures.push(m) };
    await closeAll({ github, core, context, numbers: [7, 9], botLogin: BOT });
    assert.deepEqual(done, [7, 9]);
    assert.deepEqual(failures, []);
  });
});
