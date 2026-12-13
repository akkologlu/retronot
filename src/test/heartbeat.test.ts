import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HEARTBEAT_MS, HEARTBEAT_RETRY_DELAYS_MS, sendHeartbeat } from "@/lib/heartbeat";

const ok = { error: null };
const failed = { error: { message: "fetch failed" } };

// Lets the pending promise chain settle without moving the clock.
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("sendHeartbeat", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends once when the beat succeeds", async () => {
    const send = vi.fn().mockResolvedValue(ok);
    sendHeartbeat(send);
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("retries a beat the server answered with an error", async () => {
    const send = vi.fn().mockResolvedValueOnce(failed).mockResolvedValue(ok);
    sendHeartbeat(send);
    await settle();
    expect(send).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HEARTBEAT_RETRY_DELAYS_MS[0] - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);

    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("retries a beat whose request was rejected", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(ok);
    sendHeartbeat(send);
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("gives up after the last retry, before the next regular beat", async () => {
    const send = vi.fn().mockResolvedValue(failed);
    sendHeartbeat(send);
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1 + HEARTBEAT_RETRY_DELAYS_MS.length);

    const total = HEARTBEAT_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBeLessThan(HEARTBEAT_MS);
  });

  it("stops retrying once cancelled", async () => {
    const send = vi.fn().mockResolvedValue(failed);
    const cancel = sendHeartbeat(send);
    await settle();
    cancel();
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not schedule a retry when cancelled while the request is in flight", async () => {
    let answer: (value: typeof failed) => void = () => {};
    const send = vi.fn(() => new Promise<typeof failed>(resolve => { answer = resolve; }));
    const cancel = sendHeartbeat(send);
    await settle();
    cancel();
    answer(failed);
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
