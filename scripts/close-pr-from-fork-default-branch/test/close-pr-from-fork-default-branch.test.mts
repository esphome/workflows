import assert from "node:assert/strict";
import { describe, it } from "node:test";

// The vitest matchers this test uses, on node:test.
const expect = (actual: any) => ({
  toBe: (expected: unknown) => assert.equal(actual, expected),
  toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
  toMatch: (re: RegExp) => assert.match(actual, re),
  toHaveLength: (n: number) => assert.equal(actual.length, n),
  toBeLessThan: (n: number) => assert.ok(actual < n, `${actual} is not less than ${n}`),
});

type Module = {
  checkPullRequest: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  closePrFromForkDefaultBranch: (args: Record<string, unknown>) => Promise<void>;
  useApp: (args: Record<string, unknown>) => boolean;
  buildComment: (args: Record<string, unknown>) => string;
  parseBranches: (text: string) => string[];
  MARKER: string;
};

const { checkPullRequest, closePrFromForkDefaultBranch, useApp, buildComment, parseBranches, MARKER } = (
  (await import("../close-pr-from-fork-default-branch.cjs")) as { default: Module }
).default;

const REPO = { owner: "esphome", repo: "esphome-docs" };
const BOT = "esphomebot[bot]";
const LEGACY_BOT = "github-actions[bot]";

type Comment = { user?: { login: string }; body?: string };

// pages are the pages of comments listComments returns; pulled counts how many
// of them paginate fed to the mapper before it stopped.
function makeGithub(
  opts: {
    pull?: Record<string, unknown>;
    pages?: Comment[][];
    getError?: boolean;
    listError?: boolean;
    createError?: boolean;
    updateError?: boolean;
  } = {}
) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const state = { fed: 0 };
  const listComments = () => {};
  const pull = {
    number: 9,
    state: "open",
    user: { login: "contributor" },
    labels: [],
    base: { ref: "current", repo: { id: 1, default_branch: "current" } },
    head: { ref: "current", repo: { id: 2, full_name: "contributor/esphome-docs" } },
    ...opts.pull,
  };
  return {
    calls,
    state,
    github: {
      paginate: async (
        fn: unknown,
        args: Record<string, unknown>,
        map: (r: { data: Comment[] }, done: () => void) => unknown[]
      ) => {
        expect(fn).toBe(listComments);
        expect(args).toEqual({ ...REPO, issue_number: 9, per_page: 100 });
        calls.push({ name: "listComments", args });
        if (opts.listError) throw new Error("rate limited");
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
        pulls: {
          get: async (args: Record<string, unknown>) => {
            expect(args).toEqual({ ...REPO, pull_number: 9 });
            if (opts.getError) throw new Error("not found");
            return { data: pull };
          },
          update: async (args: Record<string, unknown>) => {
            if (opts.updateError) throw new Error("update failed");
            calls.push({ name: "update", args });
          },
        },
        issues: {
          listComments,
          createComment: async (args: Record<string, unknown>) => {
            if (opts.createError) throw new Error("comment failed");
            calls.push({ name: "createComment", args });
          },
        },
      },
    },
  };
}

function makeCore() {
  const infos: string[] = [];
  return { core: { info: (m: string) => void infos.push(m) }, infos };
}

const context = { repo: REPO };
const run = (github: unknown, core: unknown, extra: Record<string, unknown> = {}) =>
  closePrFromForkDefaultBranch({ github, core, context, prNumber: 9, botLogin: BOT, ...extra });
const names = (calls: { name: string }[]) => calls.map((c) => c.name);

describe("closePrFromForkDefaultBranch", () => {
  it("comments on and closes a fork PR from the default branch", async () => {
    const { github, calls } = makeGithub();
    const { core, infos } = makeCore();
    await run(github, core);
    expect(names(calls)).toEqual(["listComments", "createComment", "update"]);
    const comment = calls[1].args as { body: string };
    expect(calls[1].args).toEqual({ ...REPO, issue_number: 9, body: comment.body });
    expect(comment.body).toMatch(/^<!-- esphome\/workflows:close-pr/);
    expect(comment.body).toMatch(/Hi @contributor/);
    expect(comment.body).toMatch(/\(`contributor\/esphome-docs`\)/);
    expect(comment.body).toMatch(/same name as this repository's default branch/);
    expect(calls[2].args).toEqual({ ...REPO, pull_number: 9, state: "closed" });
    expect(infos[0]).toMatch(/Closed #9 from the current branch of contributor\/esphome-docs/);
  });

  for (const [name, branches] of [
    ["lines", "current\nnext"],
    ["commas", "current, next"],
  ] as const) {
    for (const ref of ["current", "next"]) {
      it(`closes a PR from ${ref} when the list is separated by ${name}`, async () => {
        const { github, calls } = makeGithub({
          pull: { head: { ref, repo: { id: 2, full_name: "c/d" } } },
        });
        const { core } = makeCore();
        await run(github, core, { branches });
        expect(names(calls)).toEqual(["listComments", "createComment", "update"]);
        const body = (calls[1].args as { body: string }).body;
        if (ref === "next") {
          expect(body).toMatch(/name of a protected branch of this repository/);
        }
      });
    }
  }

  const skips: [string, Record<string, unknown>, Record<string, unknown>, RegExp][] = [
    ["closed", { state: "closed" }, {}, /not open/],
    ["deleted fork", { head: { ref: "current", repo: null } }, {}, /deleted fork/],
    [
      "same repo",
      { head: { ref: "current", repo: { id: 1, full_name: "esphome/esphome-docs" } } },
      {},
      /not from a fork/,
    ],
    [
      "other head ref",
      { head: { ref: "feature", repo: { id: 2, full_name: "c/d" } } },
      {},
      /not one of current/,
    ],
    [
      "head ref outside the list",
      { head: { ref: "other", repo: { id: 2, full_name: "c/d" } } },
      { branches: "current, next" },
      /not one of current, next/,
    ],
    ["exempt label", { labels: [{ name: "keep" }] }, { exemptLabel: "keep" }, /has the keep label/],
  ];
  for (const [name, pull, extra, reason] of skips) {
    it(`skips a PR that is ${name} without writing or reading comments`, async () => {
      const { github, calls } = makeGithub({ pull });
      const { core, infos } = makeCore();
      await run(github, core, extra);
      expect(calls).toEqual([]);
      expect(infos).toHaveLength(1);
      expect(infos[0]).toMatch(reason);
    });
  }

  it("acts when the exempt label is set but absent", async () => {
    const { github, calls } = makeGithub({ pull: { labels: [{ name: "other" }] } });
    const { core } = makeCore();
    await run(github, core, { exemptLabel: "keep" });
    expect(names(calls)).toEqual(["listComments", "createComment", "update"]);
  });

  it("does not comment again but still closes, stopping at the first page with the marker", async () => {
    const pages = [
      [{ user: { login: "someone" }, body: "hello" }, { user: { login: BOT } }],
      [{ user: { login: BOT }, body: `${MARKER}\nHi` }],
      [{ user: { login: "late" }, body: "never read" }],
    ];
    const { github, calls, state } = makeGithub({ pages });
    const { core, infos } = makeCore();
    await run(github, core);
    expect(names(calls)).toEqual(["listComments", "update"]);
    expect(state.fed).toBe(2);
    expect(infos[0]).toMatch(/already has the explanation comment/);
    expect(infos[1]).toMatch(/Closed #9/);
  });

  it("reads every page when there is no marker comment", async () => {
    const pages = [[{ user: { login: "a" }, body: "x" }], [{ body: "ghost" }]];
    const { github, calls, state } = makeGithub({ pages });
    const { core } = makeCore();
    await run(github, core);
    expect(state.fed).toBe(2);
    expect(names(calls)).toEqual(["listComments", "createComment", "update"]);
  });

  it("counts a marker comment from GITHUB_TOKEN, as earlier releases posted", async () => {
    const pages = [[{ user: { login: LEGACY_BOT }, body: `${MARKER}\nHi` }]];
    const { github, calls } = makeGithub({ pages });
    const { core } = makeCore();
    await run(github, core);
    expect(names(calls)).toEqual(["listComments", "update"]);
  });

  it("fails without a bot login, before any API call", async () => {
    const { github, calls } = makeGithub();
    const { core } = makeCore();
    await assert.rejects(run(github, core, { botLogin: "" }), /botLogin is required/);
    expect(calls).toEqual([]);
  });

  it("does not count a marker comment from another user", async () => {
    const pages = [[{ user: { login: "contributor" }, body: MARKER }]];
    const { github, calls } = makeGithub({ pages });
    const { core } = makeCore();
    await run(github, core);
    expect(names(calls)).toEqual(["listComments", "createComment", "update"]);
  });

  it("passes the example branch and note into the comment", async () => {
    const { github, calls } = makeGithub();
    const { core } = makeCore();
    await run(github, core, { exampleBranch: "my-fix", branchNote: " Holds docs. " });
    const body = (calls[1].args as { body: string }).body;
    expect(body).toMatch(/default branch\. Holds docs\. Working directly/);
    expect(body).toMatch(/git checkout -b my-fix upstream\/current/);
  });

  it("does not close when commenting fails", async () => {
    const { github, calls } = makeGithub({ createError: true });
    const { core } = makeCore();
    await assert.rejects(run(github, core), /comment failed/);
    expect(names(calls)).toEqual(["listComments"]);
  });

  it("propagates a failure to read the comments without writing", async () => {
    const { github, calls } = makeGithub({ listError: true });
    const { core } = makeCore();
    await assert.rejects(run(github, core), /rate limited/);
    expect(names(calls)).toEqual(["listComments"]);
  });

  it("propagates a failure to close after commenting", async () => {
    const { github, calls } = makeGithub({ updateError: true });
    const { core } = makeCore();
    await assert.rejects(run(github, core), /update failed/);
    expect(names(calls)).toEqual(["listComments", "createComment"]);
  });

  it("propagates a failure to read the pull request", async () => {
    const { github, calls } = makeGithub({ getError: true });
    const { core } = makeCore();
    await assert.rejects(run(github, core), /not found/);
    expect(calls).toEqual([]);
  });
});

describe("checkPullRequest", () => {
  const check = (github: unknown, extra: Record<string, unknown> = {}) =>
    checkPullRequest({ github, core: makeCore().core, context, prNumber: 9, ...extra });

  it("returns the pull request when it should be closed, without writing", async () => {
    const { github, calls } = makeGithub();
    const pull = await check(github);
    expect(pull?.number).toBe(9);
    expect(calls).toEqual([]);
  });

  it("returns null for a pull request to leave open", async () => {
    const { github } = makeGithub({ pull: { labels: [{ name: "keep" }] } });
    expect(await check(github, { exemptLabel: "keep" })).toBe(null);
  });
});

describe("useApp", () => {
  const decide = (clientId: string, hasKey: boolean) => {
    const warnings: string[] = [];
    const core = { warning: (m: string) => void warnings.push(m) };
    return { result: useApp({ core, clientId, hasKey }), warnings };
  };

  it("uses the app when both its client id and key are set", () => {
    expect(decide("Iv1.abc", true)).toEqual({ result: true, warnings: [] });
  });

  it("uses GITHUB_TOKEN quietly when neither is set", () => {
    expect(decide("", false)).toEqual({ result: false, warnings: [] });
  });

  for (const [name, clientId, hasKey] of [
    ["only the client id", "Iv1.abc", false],
    ["only the key", "", true],
  ] as const) {
    it(`warns and uses GITHUB_TOKEN with ${name}`, () => {
      const { result, warnings } = decide(clientId, hasKey);
      expect(result).toBe(false);
      expect(warnings[0]).toMatch(/Only one of app-client-id and ESPHOME_GITHUB_APP_PRIVATE_KEY/);
    });
  }

  it("defaults to GITHUB_TOKEN", () => {
    expect(useApp({ core: {} })).toBe(false);
  });
});

describe("parseBranches", () => {
  it("splits on newlines and commas, trimming and dropping empties", () => {
    expect(parseBranches(" a ,b\n\n c\r\n,, ")).toEqual(["a", "b", "c"]);
    expect(parseBranches("")).toEqual([]);
  });
});

describe("buildComment", () => {
  const args = {
    owner: "esphome",
    repo: "esphome-docs",
    author: "contributor",
    headRef: "current",
    headRepo: "contributor/esphome-docs",
    baseRef: "next",
    defaultBranch: "current",
  };

  it("starts with the marker, then the greeting", () => {
    const lines = buildComment(args).split("\n");
    expect(lines[0]).toBe(MARKER);
    expect(lines[1]).toBe("Hi @contributor, thanks for opening a pull request! :tada:");
  });

  it("describes the default branch and uses the defaults", () => {
    const body = buildComment(args);
    expect(body).toMatch(
      /which is the same name as this repository's default branch\. Working directly on `current`/
    );
    expect(body).toMatch(/git checkout -b my-feature-branch upstream\/next/);
    expect(body).toMatch(/from `my-feature-branch` into `esphome\/esphome-docs:next`/);
    expect(body).toMatch(/git remote add upstream https:\/\/github.com\/esphome\/esphome-docs.git/);
    expect(body).toMatch(/git branch current-backup\n/);
    expect(body).toMatch(/git reset --hard upstream\/current/);
    expect(body).toMatch(/git cherry-pick upstream\/current\.\.current-backup\n/);
    // The copy is made before the reset that discards the PR's commits.
    expect(body.indexOf("git branch current-backup")).toBeLessThan(
      body.indexOf("git reset --hard")
    );
  });

  it("describes a protected branch, with the note and a custom example", () => {
    const body = buildComment({
      ...args,
      headRef: "next",
      branchNote: "  It holds upcoming changes.  ",
      exampleBranch: "docs-fix",
    });
    expect(body).toMatch(
      /which is the name of a protected branch of this repository\. It holds upcoming changes\. Working directly on `next`/
    );
    expect(body).toMatch(/git push origin docs-fix/);
  });

  it("treats a blank note as none and contains no em dash", () => {
    const body = buildComment({ ...args, branchNote: "   " });
    expect(body).toMatch(/default branch\. Working/);
    expect(body.includes(String.fromCharCode(0x2014))).toBe(false);
  });
});
