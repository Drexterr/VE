import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, WeakPasswordError } from "./password.js";

describe("hashPassword / verifyPassword", () => {
  it("hashes a password and verifies the correct password against it", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash).not.toBe("correct-horse-battery-staple");
    await expect(verifyPassword("correct-horse-battery-staple", hash)).resolves.toBe(true);
  });

  it("rejects the wrong password against a real hash", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    await expect(verifyPassword("wrong-password", hash)).resolves.toBe(false);
  });

  it("produces a different hash for the same password each time (random salt)", async () => {
    const a = await hashPassword("same-password-123");
    const b = await hashPassword("same-password-123");
    expect(a).not.toBe(b);
    await expect(verifyPassword("same-password-123", a)).resolves.toBe(true);
    await expect(verifyPassword("same-password-123", b)).resolves.toBe(true);
  });

  it("rejects a too-short password before ever hashing it", async () => {
    await expect(hashPassword("short")).rejects.toBeInstanceOf(WeakPasswordError);
  });
});
