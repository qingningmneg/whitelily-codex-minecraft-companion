import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  VerifiedExperienceStore,
  projectVerifiedExperiences,
  type VerifiedExperienceInput,
} from "../../src/memory/verifiedExperienceStore.js";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

const directories: string[] = [];
const goal = { itemName: "bread", count: 1, origin: "self_craft", maintenance: "none" } as const;
const query = { goal, gameVersion: "1.21.5", skillVersion: 1 };
function verified(taskId = "task-one"): VerifiedExperienceInput {
  return {
    taskId,
    resourceGoal: goal,
    gameVersion: "1.21.5",
    skillVersion: 1,
    verification: {
      status: "completed",
      itemGoalMet: true,
      maintenanceGoalMet: true,
      reasonCodes: [],
    },
    resultChain: { taskId, complete: true, completedActionCount: 1 },
    steps: [{ kind: "craft_item", itemName: "bread", count: 1 }],
  };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "whitelily-verified-experience-"));
  directories.push(root);
  const path = join(root, "verified-experience.json");
  return { root, path, store: new VerifiedExperienceStore(path) };
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("VerifiedExperienceStore (automated fixtures)", () => {
  it("persists only completed evidence with a complete task-bound result chain", async () => {
    const { store, path } = await fixture();
    await expect(store.commitVerified(verified())).resolves.toBe("stored");
    const records = await new VerifiedExperienceStore(path).query(query);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      schemaVersion: 1,
      goal,
      gameVersion: "1.21.5",
      skillVersion: 1,
      steps: [{ kind: "craft_item", itemName: "bread", count: 1 }],
      evidence: {
        status: "completed",
        itemGoalMet: true,
        maintenanceGoalMet: true,
        completedActionCount: 1,
      },
      successCount: 1,
      failureCount: 0,
    });
    expect(records[0]!.preconditions).toContain("current_recipe_and_workstation");
    const persisted = await readFile(path, "utf8");
    expect(persisted).not.toContain("task-one");
    expect(persisted).not.toMatch(/turnLease|position|queue|summary/);
    records[0]!.steps[0]!.itemName = "stone";
    expect((await store.query(query))[0]!.steps[0]!.itemName).toBe("bread");
  });

  it("validates the verifier's fresh quantity without persisting transient inventory", async () => {
    const { store, path } = await fixture();
    const input = verified();
    input.resourceGoal = { ...input.resourceGoal, count: 2 };
    input.steps = [{ kind: "craft_item", itemName: "bread", count: 2 }];
    for (const verifiedCount of [0, 1, 2.1, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        store.commitVerified({ ...input, verification: { ...input.verification, verifiedCount } }),
      ).resolves.toBe("rejected");
    }
    await expect(
      store.commitVerified({ ...input, verification: { ...input.verification, verifiedCount: 2 } }),
    ).resolves.toBe("stored");
    expect((await store.query(query))[0]?.goal.count).toBe(2);
    expect(await readFile(path, "utf8")).not.toContain("verifiedCount");
  });

  it("rejects partial, unverified, wrong-task, missing-chain and model-only inputs", async () => {
    const { store } = await fixture();
    const input = verified();
    const invalid = [
      { ...input, verification: { ...input.verification, status: "partial" } },
      { ...input, verification: { ...input.verification, status: "unverified" } },
      { ...input, verification: { ...input.verification, itemGoalMet: false } },
      { ...input, verification: { ...input.verification, maintenanceGoalMet: false } },
      {
        ...input,
        verification: { ...input.verification, reasonCodes: ["RESOURCE_ITEM_GOAL_UNMET"] },
      },
      { ...input, resultChain: { ...input.resultChain, taskId: "another-task" } },
      { ...input, resultChain: { ...input.resultChain, complete: false } },
      { ...input, resultChain: { ...input.resultChain, completedActionCount: 2 } },
      { ...input, resultChain: undefined },
      { ...input, steps: [] },
      {
        ...input,
        steps: [{ kind: "craft_item", summary: "done", position: { x: 1, y: 2, z: 3 } }],
      },
      { status: "completed", reply: "I made bread" },
    ];
    for (const value of invalid)
      await expect(store.commitVerified(value as VerifiedExperienceInput)).resolves.toBe(
        "rejected",
      );
    expect(await store.query(query)).toEqual([]);
  });

  it("deduplicates a task across retries, restart and concurrent store instances", async () => {
    const { store, path } = await fixture();
    const other = new VerifiedExperienceStore(path);
    const results = await Promise.all([
      store.commitVerified(verified()),
      other.commitVerified(verified()),
    ]);
    expect(results.sort()).toEqual(["duplicate", "stored"]);
    await expect(new VerifiedExperienceStore(path).commitVerified(verified())).resolves.toBe(
      "duplicate",
    );
    expect(await store.query(query)).toHaveLength(1);
  });

  it("retains concurrent distinct completions and filters versions, origin and maintenance", async () => {
    const { store, path } = await fixture();
    await Promise.all([
      store.commitVerified(verified("one")),
      new VerifiedExperienceStore(path).commitVerified(verified("two")),
    ]);
    expect(await store.query(query)).toHaveLength(2);
    for (const changed of [
      { ...query, gameVersion: "1.21.6" },
      { ...query, skillVersion: 2 },
      { ...query, goal: { ...goal, origin: "have" as const } },
      { ...query, goal: { ...goal, maintenance: "restore_crop" as const } },
      { ...query, goal: { ...goal, itemName: "custom:bread" } },
    ])
      expect(await store.query(changed)).toEqual([]);
    expect(
      await store.query({ ...query, goal: { ...goal, itemName: "minecraft:bread", count: 4 } }),
    ).toHaveLength(2);
  });

  it("bounds storage at 100 records and returns at most three methods", async () => {
    const { store } = await fixture();
    for (let index = 0; index < 100; index++)
      expect(await store.commitVerified(verified(`task-${index}`))).toBe("stored");
    expect(await store.commitVerified(verified("overflow"))).toBe("capacity");
    expect(await store.commitVerified(verified("task-0"))).toBe("duplicate");
    expect(await store.query(query)).toHaveLength(3);
  }, 30000);

  it("keeps the previous document after an interrupted commit and permits retry", async () => {
    const { store, path } = await fixture();
    await store.commitVerified(verified("first"));
    const failing = new VerifiedExperienceStore(path, {
      fileIo: {
        ...nodeAtomicJsonFileIo,
        rename: async (source, destination) => {
          if (destination === path) throw new Error("injected interrupted publication");
          await nodeAtomicJsonFileIo.rename(source, destination);
        },
      },
    });
    await expect(failing.commitVerified(verified("second"))).rejects.toThrow();
    const restored = new VerifiedExperienceStore(path);
    expect(await restored.query(query)).toHaveLength(1);
    expect(await restored.commitVerified(verified("second"))).toBe("stored");
    expect(await restored.query(query)).toHaveLength(2);
  });

  it("records each use once across concurrent instances and lowers failed method priority", async () => {
    const { store, path } = await fixture();
    await store.commitVerified(verified("one"));
    await store.commitVerified(verified("two"));
    const first = (await store.query(query))[0]!;
    const use = {
      experienceId: first.id,
      taskId: "failed-use",
      outcome: "method_failure" as const,
    };
    expect(
      (
        await Promise.all([store.recordUse(use), new VerifiedExperienceStore(path).recordUse(use)])
      ).sort(),
    ).toEqual(["duplicate", "updated"]);
    const after = await store.query(query);
    expect(after[1]!.id).toBe(first.id);
    expect(after[1]).toMatchObject({ successCount: 1, failureCount: 1 });
    expect(await store.recordUse({ ...use, outcome: "verified_success" })).toBe("duplicate");
    expect(
      await store.recordUse({ ...use, taskId: "fresh-use", outcome: "verified_success" }),
    ).toBe("updated");
    expect((await store.query(query)).find((record) => record.id === first.id)).toMatchObject({
      successCount: 2,
      failureCount: 1,
    });
  });

  it("reserves room for different methods and remembers real failures across neutral interruptions", async () => {
    const { store, path } = await fixture();
    for (let i = 0; i < 4; i++) {
      const input = verified("direct-" + i);
      await store.commitVerified({
        ...input,
        steps: [{ kind: "craft_item", itemName: "bread", count: i + 1 }],
      });
    }
    const alternative = verified("alternative");
    await store.commitVerified({
      ...alternative,
      steps: [{ kind: "harvest_crop" }, ...alternative.steps],
      resultChain: { ...alternative.resultChain, completedActionCount: 2 },
    });
    const methods = await store.query(query);
    const direct = methods.find((m) => m.steps.length === 1)!;
    const other = methods.find((m) => m.steps.length === 2)!;
    expect(other).toBeDefined();
    const current = async () =>
      projectVerifiedExperiences(await new VerifiedExperienceStore(path).query(query));
    const use = async (
      taskId: string,
      outcome: "method_failure" | "interrupted" | "service_unavailable" | "verified_success",
    ) => {
      expect(await store.recordUse({ experienceId: direct.id, taskId, outcome })).toBe("updated");
    };
    await use("f1", "method_failure");
    await use("cancel", "interrupted");
    await use("server", "service_unavailable");
    const first = await current();
    expect(first[0]).toMatchObject({ experienceId: other.id });
    expect(first[1]).toMatchObject({ reuseAdvice: "recheck" });
    await use("f2", "method_failure");
    expect((await current())[1]).toMatchObject({ reuseAdvice: "alternative_first" });
    await use("ok", "verified_success");
    expect((await current())[1]).not.toHaveProperty("reuseAdvice");
    expect(await readFile(path, "utf8")).not.toContain("reuseAdvice");
  });

  it("treats stop and service errors as neutral without losing use deduplication", async () => {
    const { store, path } = await fixture();
    await store.commitVerified(verified());
    const first = (await store.query(query))[0]!;
    expect(
      await store.recordUse({
        experienceId: first.id,
        taskId: "task-one",
        outcome: "verified_success",
      }),
    ).toBe("duplicate");
    for (const outcome of ["interrupted", "service_unavailable"] as const) {
      const use = { experienceId: first.id, taskId: outcome, outcome };
      expect(await store.recordUse(use)).toBe("updated");
      expect(await new VerifiedExperienceStore(path).recordUse(use)).toBe("duplicate");
    }
    expect((await store.query(query))[0]).toMatchObject({ successCount: 1, failureCount: 0 });
    expect(
      await store.recordUse({
        experienceId: "unknown",
        taskId: "another",
        outcome: "method_failure",
      }),
    ).toBe("unavailable");
  });

  it("leaves ordinary memories readable with a missing or corrupt experience document", async () => {
    const { root, path, store } = await fixture();
    const memories = new ScopedMemoryStore(join(root, "memories.json"));
    await memories.add({
      category: "preference",
      summary: "喜欢种小麦",
      importance: 2,
      scope: "global",
    });
    expect(await store.query(query)).toEqual([]);
    await writeFile(path, "{broken", "utf8");
    await expect(store.query(query)).rejects.toThrow();
    expect((await memories.list())[0]!.summary).toBe("喜欢种小麦");
    expect(await readFile(path, "utf8")).toBe("{broken");
  });
});
