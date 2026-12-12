import assert from "node:assert/strict";
import { describe, it } from "node:test";

type Module = {
  findItems: (args: Record<string, unknown>) => Promise<number[]>;
  closeAutonomousAgent: (args: Record<string, unknown>) => Promise<void>;
  COMMENT: string;
  MARKER: string;
};

const { findItems, closeAutonomousAgent, COMMENT, MARKER } = (
  (await import("../close-autonomous-agent.cjs")) as { default: Module }
).default;

const REPO = { owner: "esphome", repo: "esphome" };
const BOT = "esphomebot[bot]";
const LABEL = "autonomous-agent";
const context = { repo: REPO };

type Comment = { user?: { login: string }; body?: string };
type Call = { name: string; args: Record<string, unknown> };

// pages are the pages of comments listComments returns; state.fed counts how
// many of them paginate fed to the mapper before it stopped.
function makeGithub(opts: { item?: Record<string, unknown>; pages?: Comment[][] } = {}) {
  const calls: Call[] = [];
  const state = { fed: 0 };
  const listComments = () => {};
  const item = { number: 7, state: "open", locked: false, labels: [{ name: LABEL }], ...opts.item };
  const record = (name: string) => async (args: Record<string, unknown>) => void calls.push({ name, args });
  return {
    calls,
    state,
    github: {
      paginate: async (
        fn: unknown,
        args: Record<string, unknown>,
        map: (r: { data: Comment[] }, done: () => void) => unknown[]
      ) => {
        assert.equal(fn, listComments);
        assert.deepEqual(args, { ...REPO, issue_number: 7, per_page: 100 });
        let stopped = false;
        for (const page of opts.pages ?? []) {
          state.fed++;
          map({ data: page }, () => {
            stopped = true;
          });
          if (stopped) break;
        }
        return [];
      },
      rest: {
        issues: {
          get: async (args: Record<string, unknown>) => {
            assert.deepEqual(args, { ...REPO, issue_number: 7 });
            return { data: item };
          },
          listComments,
          createComment: record("createComment"),
          update: record("update"),
          lock: record("lock"),
        },
      },
    },
  };
}

function makeCore() {
  const infos: string[] = [];
  return { core: { info: (m: string) => void infos.push(m) }, infos };
}

const run = (github: unknown, core: unknown, extra: Record<string, unknown> = {}) =>
  closeAutonomousAgent({ github, core, context, number: 7, botLogin: BOT, label: LABEL, ...extra });
const names = (calls: Call[]) => calls.map((c) => c.name);
const ref = { ...REPO, issue_number: 7 };

describe("closeAutonomousAgent", () => {
  it("comments on, closes as not planned and locks an open issue", async () => {
    const { github, calls } = makeGithub();
    const { core, infos } = makeCore();
    await run(github, core);
    assert.deepEqual(calls, [
      { name: "createComment", args: { ...ref, body: COMMENT } },
      { name: "update", args: { ...ref, state: "closed", state_reason: "not_planned" } },
      { name: "lock", args: { ...ref, lock_reason: "spam" } },
    ]);
    assert.deepEqual(infos, ["Closed and locked #7."]);
  });

  it("closes a pull request without a state reason", async () => {
    const { github, calls } = makeGithub({ item: { pull_request: { url: "x" } } });
    const { core } = makeCore();
    await run(github, core);
    assert.deepEqual(calls[1], { name: "update", args: { ...ref, state: "closed" } });
  });

  it("matches labels given as plain strings", async () => {
    const { github, calls } = makeGithub({ item: { labels: [LABEL] } });
    const { core } = makeCore();
    await run(github, core);
    assert.deepEqual(names(calls), ["createComment", "update", "lock"]);
  });

  it("only locks an item a maintainer already closed", async () => {
    const { github, calls } = makeGithub({ item: { state: "closed" } });
    const { core } = makeCore();
    await run(github, core);
    assert.deepEqual(names(calls), ["createComment", "lock"]);
  });

  it("only closes an item that is already locked", async () => {
    const { github, calls } = makeGithub({ item: { locked: true } });
    const { core } = makeCore();
    await run(github, core);
    assert.deepEqual(names(calls), ["createComment", "update"]);
  });

  it("skips an item whose label was removed, without reading comments", async () => {
    const { github, calls, state } = makeGithub({
      item: { labels: [{ name: "bug" }] },
      pages: [[{ user: { login: BOT }, body: MARKER }]],
    });
    const { core, infos } = makeCore();
    await run(github, core);
    assert.deepEqual(calls, []);
    assert.equal(state.fed, 0);
    assert.deepEqual(infos, [`#7 no longer has the ${LABEL} label; skipping.`]);
  });

  it("does not comment twice, stopping at the first page with its marker", async () => {
    const pages = [
      [{ user: { login: "someone" }, body: "hello" }, { user: { login: BOT } }, {}],
      [{ user: { login: BOT }, body: `${MARKER}\nClosing` }],
      [{ user: { login: "late" }, body: "never read" }],
    ];
    const { github, calls, state } = makeGithub({ pages });
    const { core } = makeCore();
    await run(github, core);
    assert.deepEqual(names(calls), ["update", "lock"]);
    assert.equal(state.fed, 2);
  });

  it("ignores the marker in a comment by anyone else", async () => {
    const { github, calls } = makeGithub({ pages: [[{ user: { login: "author" }, body: MARKER }]] });
    const { core } = makeCore();
    await run(github, core);
    assert.deepEqual(names(calls), ["createComment", "update", "lock"]);
  });

  it("needs the bot login", async () => {
    const { github } = makeGithub();
    const { core } = makeCore();
    await assert.rejects(run(github, core, { botLogin: "" }), /botLogin is required/);
  });
});

describe("findItems", () => {
  it("returns labeled items that are open or not yet locked", async () => {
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
    assert.deepEqual(await findItems({ github, context, label: LABEL }), [1, 2, 3]);
  });
});

describe("COMMENT", () => {
  it("starts with the marker and links the policy", () => {
    assert.match(COMMENT, /^<!-- esphome\/workflows:close-autonomous-agent -->\n/);
    assert.match(COMMENT, /\(https:\/\/contributors\.home-assistant\.io\/start\/ai-policy\/\)/);
    assert.match(COMMENT, /created by autonomous agents\.$/);
  });
});
