import { describe, expect, it } from "vitest";
import { isFinalAttempt } from "./attempt-policy.js";

describe("isFinalAttempt", () => {
  it("is false while more attempts remain", () => {
    expect(isFinalAttempt(1, 3)).toBe(false);
    expect(isFinalAttempt(2, 3)).toBe(false);
  });

  it("is true once attemptsMade reaches the configured max", () => {
    expect(isFinalAttempt(3, 3)).toBe(true);
  });

  it("is true past the configured max too (defensive — should never actually happen)", () => {
    expect(isFinalAttempt(4, 3)).toBe(true);
  });

  it("defaults to 1 attempt (final immediately) when no attempts option was configured", () => {
    expect(isFinalAttempt(1, undefined)).toBe(true);
  });
});
