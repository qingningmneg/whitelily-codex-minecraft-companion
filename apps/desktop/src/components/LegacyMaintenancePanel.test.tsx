import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  LegacyMaintenancePreviewResult,
  LegacyMaintenanceCommitResult,
} from "../../../../src/resources/legacyMaintenanceReviewTypes.js";
import type { WhiteLilyAppApi, DesktopRendererEvent } from "../desktopApi.js";
import { LegacyMaintenancePanel } from "./LegacyMaintenancePanel.js";

const owner = {
  revision: 1,
  ownerUsername: "TestOwner",
  configured: true,
  presence: "online",
} as const;
const previewId = "1".repeat(32);
const rowToken = "2".repeat(32);
const ready = (): Extract<LegacyMaintenancePreviewResult, { status: "ready" }> => ({
  status: "ready",
  previewId,
  expiresAt: new Date(Date.now() + 120000).toISOString(),
  nextCursor: null,
  rows: [0, 1].map((x) => ({
    rowToken: x === 0 ? rowToken : "3".repeat(32),
    plot: { x, y: 64, z: 0 },
    originalStatus: "needs_replant",
    resolution: "unresolved",
    canAssociate: true,
    canRelease: true,
    canReinstate: false,
  })),
});
function fixture() {
  let listener: ((event: DesktopRendererEvent) => void) | undefined;
  const api = {
    previewLegacyMaintenance: vi.fn<WhiteLilyAppApi["previewLegacyMaintenance"]>(async () =>
      ready(),
    ),
    commitLegacyMaintenance: vi.fn<WhiteLilyAppApi["commitLegacyMaintenance"]>(async (input) => ({
      status: "applied",
      decision: input.decision,
      remainingUnknown: 1,
    })),
    cancelLegacyMaintenance: vi.fn<WhiteLilyAppApi["cancelLegacyMaintenance"]>(async () => ({
      cancelled: true,
    })),
    subscribeRuntime: (value: (event: DesktopRendererEvent) => void) => {
      listener = value;
      return () => {
        listener = undefined;
      };
    },
  };
  return { api, emit: (event: DesktopRendererEvent) => listener?.(event) };
}
async function chooseRelease() {
  await userEvent.selectOptions(
    await screen.findByLabelText("Decision for plot 0, 64, 0"),
    "release_legacy",
  );
  await userEvent.click(
    screen.getByLabelText(
      "I understand this removes this obligation's local block; it does not prove the plot was restored.",
    ),
  );
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("LegacyMaintenancePanel explicit human decisions", () => {
  it("previews only, with no preselected decision or acknowledgement and no mutation", async () => {
    const h = fixture();
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    const select = (await screen.findByLabelText(
      "Decision for plot 0, 64, 0",
    )) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen
        .getAllByRole<HTMLButtonElement>("button", { name: "Confirm selected decision" })
        .every((button) => button.disabled),
    ).toBe(true);
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
    expect(
      screen.getByText("Releasing an obligation is not proof that its plot was restored."),
    ).toBeTruthy();
  });

  it("requires a row-specific choice and acknowledgement, and fast double click submits once", async () => {
    const h = fixture();
    let resolve!: (result: LegacyMaintenanceCommitResult) => void;
    h.api.commitLegacyMaintenance.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await userEvent.selectOptions(
      await screen.findByLabelText("Decision for plot 0, 64, 0"),
      "release_legacy",
    );
    expect(
      (screen.getByRole("button", { name: "Confirm release" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByLabelText(
        "I understand this removes this obligation's local block; it does not prove the plot was restored.",
      ),
    );
    await userEvent.dblClick(screen.getByRole("button", { name: "Confirm release" }));
    expect(h.api.commitLegacyMaintenance).toHaveBeenCalledTimes(1);
    expect(h.api.commitLegacyMaintenance).toHaveBeenCalledWith({
      previewId,
      rowToken,
      decision: "release_legacy",
      acknowledgement: "released_is_not_restored",
    });
    await act(async () =>
      resolve({ status: "applied", decision: "release_legacy", remainingUnknown: 1 }),
    );
    expect(
      await screen.findByText("Release saved. This does not prove that the plot was restored."),
    ).toBeTruthy();
    expect(screen.getByText("Unknown obligations still blocking: 1.")).toBeTruthy();
    expect(h.api.previewLegacyMaintenance).toHaveBeenCalledTimes(1);
  });

  it("cancel is the zero-decision default and clears the capability", async () => {
    const h = fixture();
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await chooseRelease();
    await userEvent.click(screen.getByRole("button", { name: "Cancel this preview" }));
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
    expect(h.api.cancelLegacyMaintenance).toHaveBeenCalledWith({ previewId });
    expect(screen.queryByLabelText("Decision for plot 0, 64, 0")).toBeNull();
  });

  it.each(["indeterminate", "committed_stale"] as const)(
    "%s is not automatically retried; refresh performs a new read only",
    async (status) => {
      const h = fixture();
      h.api.commitLegacyMaintenance.mockResolvedValue(
        status === "indeterminate"
          ? { status, reason: "MAINTENANCE_STORAGE_UNAVAILABLE" }
          : { status, decision: "release_legacy", remainingUnknown: 1 },
      );
      render(
        <LegacyMaintenancePanel
          api={h.api}
          locale="en"
          ownerIdentity={owner}
          worldKey="synthetic-world"
        />,
      );
      await chooseRelease();
      await userEvent.click(screen.getByRole("button", { name: "Confirm release" }));
      expect(
        await screen.findByText(
          status === "indeterminate"
            ? "Unable to confirm whether the decision was saved. Refresh read-only to check; do not resubmit it."
            : "The decision was saved, but the session changed. Refresh read-only to review it.",
        ),
      ).toBeTruthy();
      expect(h.api.commitLegacyMaintenance).toHaveBeenCalledTimes(1);
      await userEvent.click(screen.getByRole("button", { name: "Refresh read-only" }));
      await screen.findByLabelText("Decision for plot 0, 64, 0");
      expect(h.api.previewLegacyMaintenance).toHaveBeenCalledTimes(2);
      expect(h.api.commitLegacyMaintenance).toHaveBeenCalledTimes(1);
      expect((screen.getByLabelText("Decision for plot 0, 64, 0") as HTMLSelectElement).value).toBe(
        "",
      );
    },
  );

  it("association needs fresh inspection, not an automatic restored result or permission", async () => {
    const h = fixture();
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await userEvent.selectOptions(
      await screen.findByLabelText("Decision for plot 0, 64, 0"),
      "associate_current",
    );
    await userEvent.click(
      screen.getByLabelText(
        "I judge that this old plot belongs to the current save and dimension.",
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Confirm association" }));
    expect(
      await screen.findByText(
        "Association saved. Fresh inspection is still required before restoration can be confirmed.",
      ),
    ).toBeTruthy();
    expect(h.api.commitLegacyMaintenance).toHaveBeenCalledWith({
      previewId,
      rowToken,
      decision: "associate_current",
      acknowledgement: "ownership_is_my_judgment",
    });
  });

  it("reinstate is offered only for a released row and requires its own acknowledgement", async () => {
    const h = fixture();
    const value = ready();
    value.rows = [
      {
        ...value.rows[0]!,
        resolution: "released_by_owner",
        canAssociate: false,
        canRelease: false,
        canReinstate: true,
      },
    ];
    h.api.previewLegacyMaintenance.mockResolvedValue(value);
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    const select = await screen.findByLabelText("Decision for plot 0, 64, 0");
    expect(screen.queryByRole("option", { name: "Release this legacy obligation" })).toBeNull();
    await userEvent.selectOptions(select, "reinstate_blocking");
    await userEvent.click(
      screen.getByLabelText("I understand this will restore the unknown-obligation block."),
    );
    await userEvent.click(screen.getByRole("button", { name: "Confirm reinstatement" }));
    expect(
      await screen.findByText("Blocking reinstated. No physical task was started."),
    ).toBeTruthy();
    expect(h.api.commitLegacyMaintenance).toHaveBeenCalledWith({
      previewId,
      rowToken,
      decision: "reinstate_blocking",
      acknowledgement: "blocking_will_return",
    });
  });

  it("changing row or decision clears the previous acknowledgement", async () => {
    const h = fixture();
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await chooseRelease();
    await userEvent.selectOptions(
      screen.getByLabelText("Decision for plot 1, 64, 0"),
      "associate_current",
    );
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Confirm association" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByLabelText("Decision for plot 0, 64, 0") as HTMLSelectElement).value).toBe(
      "",
    );
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });

  it("pagination sends only the opaque cursor without cancelling it before consumption or making a decision", async () => {
    const h = fixture();
    const first = ready();
    first.nextCursor = "4".repeat(32);
    const next = ready();
    next.previewId = "5".repeat(32);
    next.rows = [{ ...next.rows[0]!, rowToken: "6".repeat(32), plot: { x: 16, y: 64, z: 0 } }];
    h.api.previewLegacyMaintenance.mockResolvedValueOnce(first).mockResolvedValueOnce(next);
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Next page" }));
    await screen.findByLabelText("Decision for plot 16, 64, 0");
    expect(h.api.previewLegacyMaintenance).toHaveBeenLastCalledWith({ cursor: "4".repeat(32) });
    expect(h.api.cancelLegacyMaintenance).not.toHaveBeenCalled();
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });

  it.each(["LEGACY_REVIEW_CONFLICT", "LEGACY_REVIEW_EXPIRED", "LEGACY_REVIEW_STALE"] as const)(
    "%s consumes the selection and never retries automatically",
    async (reason) => {
      const h = fixture();
      h.api.commitLegacyMaintenance.mockResolvedValue({ status: "rejected", reason });
      render(
        <LegacyMaintenancePanel
          api={h.api}
          locale="en"
          ownerIdentity={owner}
          worldKey="synthetic-world"
        />,
      );
      await chooseRelease();
      await userEvent.click(screen.getByRole("button", { name: "Confirm release" }));
      await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
      expect(h.api.commitLegacyMaintenance).toHaveBeenCalledTimes(1);
      expect(h.api.previewLegacyMaintenance).toHaveBeenCalledTimes(1);
    },
  );

  it("a failed acknowledgement is uncertain, not a retry or a raw error disclosure", async () => {
    const h = fixture();
    h.api.commitLegacyMaintenance.mockRejectedValue(new Error("synthetic-private-error"));
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await chooseRelease();
    await userEvent.click(screen.getByRole("button", { name: "Confirm release" }));
    expect(
      await screen.findByText(
        "Unable to confirm whether the decision was saved. Refresh read-only to check; do not resubmit it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("synthetic-private-error")).toBeNull();
    expect(h.api.commitLegacyMaintenance).toHaveBeenCalledTimes(1);
  });

  it("expiration clears the capability and cannot persist a decision", async () => {
    vi.useFakeTimers();
    const h = fixture();
    await act(async () => {
      render(
        <LegacyMaintenancePanel
          api={h.api}
          locale="en"
          ownerIdentity={owner}
          worldKey="synthetic-world"
        />,
      );
    });
    expect(screen.getByLabelText("Decision for plot 0, 64, 0")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(120000);
    });
    expect(screen.getByText("Preview expired. Refresh read-only and choose again.")).toBeTruthy();
    expect(screen.queryByLabelText("Decision for plot 0, 64, 0")).toBeNull();
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
    expect(h.api.cancelLegacyMaintenance).toHaveBeenCalledWith({ previewId });
  });

  it("a disconnection retires the selected capability and suppresses a late saved result", async () => {
    const h = fixture();
    let resolve!: (result: LegacyMaintenanceCommitResult) => void;
    h.api.commitLegacyMaintenance.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    await chooseRelease();
    await userEvent.click(screen.getByRole("button", { name: "Confirm release" }));
    act(() =>
      h.emit({ kind: "minecraft", revision: 1, state: { state: "disconnected", sessionId: null } }),
    );
    await act(async () =>
      resolve({ status: "applied", decision: "release_legacy", remainingUnknown: 1 }),
    );
    expect(
      screen.getByText("Session changed. Refresh read-only before making another decision."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Release saved. This does not prove that the plot was restored."),
    ).toBeNull();
    expect(h.api.cancelLegacyMaintenance).toHaveBeenCalledWith({ previewId });
    expect(h.api.commitLegacyMaintenance).toHaveBeenCalledTimes(1);
  });

  it("a late old preview cannot replace the current world's preview, and cancelling it does not cancel the new token", async () => {
    const h = fixture();
    let resolve!: (result: LegacyMaintenancePreviewResult) => void;
    const next = ready();
    next.previewId = "5".repeat(32);
    next.rows = [{ ...next.rows[0]!, rowToken: "6".repeat(32), plot: { x: 9, y: 64, z: 0 } }];
    h.api.previewLegacyMaintenance
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce(next);
    const view = render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="old-synthetic-world"
      />,
    );
    view.rerender(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="new-synthetic-world"
      />,
    );
    await screen.findByLabelText("Decision for plot 9, 64, 0");
    await act(async () => resolve(ready()));
    expect(screen.queryByLabelText("Decision for plot 0, 64, 0")).toBeNull();
    expect(screen.getByLabelText("Decision for plot 9, 64, 0")).toBeTruthy();
    expect(h.api.cancelLegacyMaintenance.mock.calls).toEqual([[{ previewId }]]);
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });

  it("unmount cancels a preview that arrives late without making a decision", async () => {
    const h = fixture();
    let resolve!: (result: LegacyMaintenancePreviewResult) => void;
    h.api.previewLegacyMaintenance.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    view.unmount();
    await act(async () => resolve(ready()));
    expect(h.api.cancelLegacyMaintenance).toHaveBeenCalledWith({ previewId });
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });

  it("missing ports or an offline owner offer no confirmation, and an active-task rejection does not stop any task", async () => {
    const h = fixture();
    h.api.previewLegacyMaintenance.mockResolvedValue({
      status: "unavailable",
      reason: "LEGACY_REVIEW_NOT_IDLE",
    });
    const view = render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    expect(
      await screen.findByText(
        "Pause and finish all tasks, queued actions and pending turns before reviewing.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    view.rerender(
      <LegacyMaintenancePanel
        api={h.api}
        locale="en"
        ownerIdentity={{ ...owner, presence: "offline" }}
        worldKey="synthetic-world"
      />,
    );
    await screen.findByText(
      "Legacy review is unavailable. Connect a trusted world with the configured owner online.",
    );
    expect(h.api.previewLegacyMaintenance).toHaveBeenCalledTimes(1);
    view.rerender(
      <LegacyMaintenancePanel
        api={{}}
        locale="en"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });

  it("a failed runtime subscription is unavailable, not a page crash or an idle assumption", async () => {
    const h = fixture();
    h.api.subscribeRuntime = () => {
      throw new Error("synthetic unavailable event bridge");
    };
    expect(() =>
      render(
        <LegacyMaintenancePanel
          api={h.api}
          locale="en"
          ownerIdentity={owner}
          worldKey="synthetic-world"
        />,
      ),
    ).not.toThrow();
    expect(
      await screen.findByText(
        "Legacy review is unavailable. Connect a trusted world with the configured owner online.",
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Refresh read-only" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });

  it("renders Chinese ownership and release warnings without disclosing opaque tokens", async () => {
    const h = fixture();
    const view = render(
      <LegacyMaintenancePanel
        api={h.api}
        locale="zh-CN"
        ownerIdentity={owner}
        worldKey="synthetic-world"
      />,
    );
    expect(await screen.findByRole("heading", { name: "旧补种责任核对" })).toBeTruthy();
    await userEvent.selectOptions(
      await screen.findByLabelText("地块 0, 64, 0 的处理决定"),
      "release_legacy",
    );
    expect(
      screen.getByText("我明白这会解除本地安装中该条未知旧责任的阻挡，不能证明旧地块已经恢复。"),
    ).toBeTruthy();
    expect(view.container.textContent).not.toContain(previewId);
    expect(view.container.textContent).not.toContain(rowToken);
    expect(view.container.textContent).not.toContain("needs_replant");
    expect(h.api.commitLegacyMaintenance).not.toHaveBeenCalled();
  });
});
