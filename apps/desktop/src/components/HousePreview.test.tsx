import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { designHouse } from "../../../../src/companion/houseDesign";
import { parseHousePreview, type HousePreview } from "../housePreview";
import { HousePreviewEntry } from "./HousePreview";
import { material } from "./houseMaterials";
import { createHouseScene, homeView } from "./houseScene";

function makePlan(revision: number): HousePreview {
  const size = { width: 15, depth: 16, height: 12 };
  return parseHousePreview({
    version: 1,
    revision,
    ...size,
    status: "preview",
    title: revision === 1 ? "河畔木屋" : "樱花庭院",
    note: "门前有花园",
    references: [{ title: "设计参考", url: "https://example.org/house" }],
    built: 0,
    blocks: designHouse({
      ...size,
      style: revision === 1 ? "cottage" : "sakura",
      garden: true,
      skylight: true,
      balcony: true,
      chimney: true,
    }),
  })!;
}

const context = {
  resetTransform: vi.fn(),
  clearRect: vi.fn(),
  setTransform: vi.fn(),
  fillRect: vi.fn(),
  strokeRect: vi.fn(),
  drawImage: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  beginPath: vi.fn(),
  closePath: vi.fn(),
  lineTo: vi.fn(),
  fill: vi.fn(),
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  // jsdom has no native dialog lifecycle. Install the two methods locally for this test.
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps chat in charge, synchronizes edits and progress, and closes after cancellation", async () => {
  let plan: HousePreview | null = null;
  const api = { readHousePreview: vi.fn(async () => plan), sendOwnerMessage: vi.fn() };
  render(<HousePreviewEntry api={api} locale="zh-CN" />);
  await act(async () => {});
  expect(screen.queryByRole("button")).toBeNull();
  plan = makePlan(1);
  await act(() => vi.advanceTimersByTimeAsync(2600));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /建房预览/ }));
  });
  expect(screen.getByRole("dialog", { name: "河畔木屋" })).toBeTruthy();
  expect(screen.getByText(/确认建造/)).toBeTruthy();
  expect(screen.getByText(/屋顶加烟囱.*取消建房/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /确认建造|取消建房/ })).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText("example.org")).toBeTruthy();
  fireEvent.change(screen.getByRole("slider"), { target: { value: "4" } });
  expect(screen.getByText("显示到第 4 层")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "放大" }));
  expect(screen.getByText("120%")).toBeTruthy();
  plan = makePlan(2);
  await act(() => vi.advanceTimersByTimeAsync(1300));
  expect(screen.getByRole("dialog", { name: "樱花庭院" })).toBeTruthy();
  expect(screen.getByText("全部 12 层")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "缩小" }));
  plan = { ...plan, status: "building", built: 42 };
  await act(() => vi.advanceTimersByTimeAsync(1300));
  expect(screen.getByText(/已建造 42/)).toBeTruthy();
  expect(screen.getByText("83%")).toBeTruthy();
  expect(screen.queryByText(/确认建造/)).toBeNull();
  plan = { ...plan, status: "paused" };
  await act(() => vi.advanceTimersByTimeAsync(1300));
  expect(screen.getByText(/继续建造/)).toBeTruthy();
  plan = { ...plan, status: "preview", built: 0, siteReady: false };
  await act(() => vi.advanceTimersByTimeAsync(1300));
  expect(screen.getByText(/重新选址/)).toBeTruthy();
  expect(screen.queryByText(/确认建造/)).toBeNull();
  plan = null;
  await act(() => vi.advanceTimersByTimeAsync(1300));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(api.sendOwnerMessage).not.toHaveBeenCalled();
  expect(api.readHousePreview.mock.calls.every((args) => args.length === 0)).toBe(true);
});

it("expires an open design without a revision change and accepts a renewed deadline", async () => {
  let plan = { ...makePlan(1), expiresAt: Date.now() + 500 };
  const api = { readHousePreview: async () => plan };
  render(<HousePreviewEntry api={api} locale="zh-CN" />);
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /建房预览/ }));
  });
  expect(screen.getByText(/确认建造/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(501));
  expect(screen.getByRole("status").textContent).toBe("已过期");
  expect(screen.queryByText(/确认建造|继续建造|重新选址/)).toBeNull();
  plan = { ...plan, expiresAt: Date.now() + 5000 };
  await act(() => vi.advanceTimersByTimeAsync(1300));
  expect(screen.getByText(/确认建造/)).toBeTruthy();
});

it.each(["paused", "building", "completed"] as const)(
  "applies deadlines to %s plans correctly",
  async (status) => {
    const plan = parseHousePreview({
      ...makePlan(1),
      status,
      note: status === "paused" ? "回复“继续建造”可从现场接着盖。" : "",
      expiresAt: Date.now() - 1,
    });
    render(<HousePreviewEntry api={{ readHousePreview: async () => plan }} locale="en" />);
    await act(async () => {});
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /House preview/ }));
    });
    expect(screen.queryByText(/确认建造|继续建造/)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      status === "paused" ? "Expired" : status === "building" ? "Building" : "Completed",
    );
  },
);

it("distinguishes drawing failure from missing data and suppresses approval guidance until redraw", async () => {
  const api = { readHousePreview: vi.fn().mockResolvedValue(makePlan(1)) };
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null);
  render(<HousePreviewEntry api={api} locale="zh-CN" />);
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /建房预览/ }));
  });
  await act(() => vi.advanceTimersByTimeAsync(30));
  expect(screen.getByRole("alert").textContent).toContain("已读取建房方案");
  expect(screen.queryByText(/确认建造/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新绘制" }));
  await act(() => vi.advanceTimersByTimeAsync(30));
  expect(screen.getByText(/确认建造/)).toBeTruthy();
});

it("rejects stale data after read errors and recovers automatically", async () => {
  const api = {
    readHousePreview: vi
      .fn()
      .mockRejectedValueOnce(new Error("hidden"))
      .mockResolvedValue(makePlan(1)),
  };
  render(<HousePreviewEntry api={api} locale="zh-CN" />);
  await act(async () => {});
  expect(screen.getByRole("alert").textContent).not.toContain("hidden");
  await act(() => vi.advanceTimersByTimeAsync(2600));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: /建房预览/ })).toBeTruthy();
});

it("draws only the visible faces and exposes the deck after lowering the cut plane", () => {
  const canvas = document.createElement("canvas");
  Object.defineProperties(canvas, { clientWidth: { value: 720 }, clientHeight: { value: 500 } });
  const draw = createHouseScene({
    width: 7,
    depth: 7,
    blocks: [
      { x: 0, y: 0, z: 0, block: "oak_log" },
      { x: 0, y: 1, z: 0, block: "oak_planks" },
    ],
  });
  draw(canvas, 2, homeView);
  expect(context.drawImage).toHaveBeenCalledTimes(5);
  context.drawImage.mockClear();
  draw(canvas, 1, homeView);
  expect(context.drawImage).toHaveBeenCalledTimes(3);
  context.drawImage.mockClear();
  draw(canvas, 1, { ...homeView, pitch: Math.PI / 2 });
  expect(context.drawImage).toHaveBeenCalledTimes(1);
});

it("covers the design engine palettes in the smallest and largest scenes", () => {
  for (const style of ["starter", "cottage", "sakura", "chalet", "modern"] as const) {
    for (const dims of [
      { width: 7, depth: 7, height: 6 },
      { width: 25, depth: 25, height: 20 },
    ]) {
      const blocks = designHouse({
        ...dims,
        style,
        chimney: true,
        balcony: true,
        skylight: true,
        garden: true,
      });
      expect(parseHousePreview({ ...makePlan(1), ...dims, blocks })).toBeTruthy();
      for (const block of new Set(blocks.map((b) => b.block)))
        expect(material(block)[0]).not.toBe(block);
    }
  }
});
