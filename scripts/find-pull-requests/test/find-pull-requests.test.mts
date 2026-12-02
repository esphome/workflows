import assert from "node:assert/strict";
import { describe, it } from "node:test";

// The vitest matchers this test uses, on node:test.
const expect = (actual: any) => ({
  toBe: (expected: unknown) => assert.equal(actual, expected),
  toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
});

type Module = {
  findPullRequests: (args: Record<string, unknown>) => Promise<number[]>;
};

const { findPullRequests } = (
  (await import("../find-pull-requests.cjs")) as { default: Module }
).default;

const REPO = { owner: "esphome", repo: "device-builder-frontend" };

describe("findPullRequests", () => {
  const HOUR = 60 * 60 * 1000;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const pr = (number: number, sha: string, repoId: number | null, updated: string) => ({
    number,
    head: { sha, repo: repoId === null ? null : { id: repoId } },
    updated_at: updated,
  });
  const open = [
    pr(1, "sha1", 10, ago(HOUR / 2)),
    pr(2, "sha1", 20, ago(HOUR)),
    pr(3, "sha2", 10, ago(3 * HOUR)),
    pr(4, "sha1", null, ago(5 * HOUR)),
  ];
  const find = (eventName: string, extra: Record<string, unknown> = {}) => {
    const list = () => {};
    return findPullRequests({
      github: {
        rest: { pulls: { list } },
        paginate: async (fn: unknown, args: Record<string, unknown>) => {
          expect(fn).toBe(list);
          expect(args).toEqual({
            ...REPO,
            state: "open",
            sort: "updated",
            direction: "desc",
            per_page: 100,
          });
          return open;
        },
      },
      context: { eventName, repo: REPO, ...extra },
      prNumber: "7",
    });
  };

  it("uses the number given to workflow_dispatch", async () => {
    expect(await find("workflow_dispatch")).toEqual([7]);
  });

  it("matches a workflow_run on head commit and head repository", async () => {
    const payload = { workflow_run: { head_sha: "sha1", head_repository: { id: 10 } } };
    expect(await find("workflow_run", { payload })).toEqual([1]);
  });

  it("takes pull requests updated in the last two hours when scheduled", async () => {
    expect(await find("schedule")).toEqual([1, 2]);
  });
});
