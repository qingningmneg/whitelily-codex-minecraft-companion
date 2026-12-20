package io.github.whitelily.bridge;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import io.github.whitelily.bridge.BreakPreviewRenderer.Target;

/** The integrated server owns the lifetime. The render thread can only report a frame or veto it. */
public final class OreReview {
  private OreReview() {}

  public record Frame(Object server, String dimension, String session, List<Target> targets,
      boolean focus, boolean frozen, long startedNanos, long deadlineNanos, int oreRevealTenths) {
    public Frame {
      targets = List.copyOf(targets);
    }
  }

  static final class Lease {
    final long start, deadline;
    private long last;
    Lease(long now) {
      start = last = now;
      deadline = start + 45_000_000_000L;
    }
    boolean valid(long now) {
      return now - deadline < 0 && now - last >= 0 && now - last < 5_000_000_000L;
    }
    boolean renew(long receipt, long now) {
      if (!valid(now) || receipt - last < 0 || now - receipt < 0) return false;
      last = receipt;
      return true;
    }
  }

  private static final AtomicReference<Display> DISPLAY = new AtomicReference<>();
  static final class Display {
    final Frame frame;
    volatile boolean drawn;
    volatile String error;
    Display(Frame frame) { this.frame = frame; }
    void publish() { DISPLAY.set(this); }
    void close() { DISPLAY.compareAndSet(this, null); }
  }

  public static Frame current() {
    var display = DISPLAY.get();
    if (display == null || display.error != null || System.nanoTime() - display.frame.deadlineNanos() >= 0)
      return null;
    return display.frame;
  }
  public static void drawn(Frame frame) {
    var display = DISPLAY.get();
    if (display != null && display.frame == frame) display.drawn = true;
  }
  public static void cancel(Frame frame) { veto(frame, "cancelled"); }
  public static void failed(Frame frame) { veto(frame, "render_failed"); }
  private static void veto(Frame frame, String reason) {
    var display = DISPLAY.get();
    if (display != null && display.frame == frame) display.error = reason;
  }
}
