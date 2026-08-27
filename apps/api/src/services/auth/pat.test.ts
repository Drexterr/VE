import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import * as patRepo from "../../repositories/personal_access_tokens.js";
import { createPAT, hashToken, InvalidTokenError, listPATs, revokePAT, verifyPAT } from "./pat.js";

describe("Personal Access Token (PAT) Service", () => {
  describe("hashToken", () => {
    it("produces deterministic 64-character hex SHA-256 digests", () => {
      const hash1 = hashToken("pat_test_12345");
      const hash2 = hashToken("pat_test_12345");
      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[a-f0-9]{64}$/);
      expect(hashToken("pat_different")).not.toBe(hash1);
    });
  });

  describe("createPAT", () => {
    it("generates a pat_ prefixed token and returns pat summary", async () => {
      const userId = randomUUID();
      const mockSummary: patRepo.PersonalAccessTokenSummary = {
        id: randomUUID(),
        user_id: userId,
        label: "Claude Desktop",
        created_at: new Date().toISOString(),
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
      };

      const insertSpy = vi.spyOn(patRepo, "insertPersonalAccessToken").mockResolvedValue(mockSummary);

      const result = await createPAT({ userId, label: "Claude Desktop" });

      expect(result.token).toMatch(/^pat_[A-Za-z0-9_-]+/);
      expect(result.pat).toEqual(mockSummary);
      expect(insertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          label: "Claude Desktop",
          tokenHash: hashToken(result.token),
          expiresAt: null,
        }),
      );

      insertSpy.mockRestore();
    });

    it("supports expiration days", async () => {
      const userId = randomUUID();
      const insertSpy = vi.spyOn(patRepo, "insertPersonalAccessToken").mockImplementation(async (params) => ({
        id: randomUUID(),
        user_id: params.userId,
        label: params.label,
        created_at: new Date().toISOString(),
        last_used_at: null,
        expires_at: params.expiresAt ? params.expiresAt.toISOString() : null,
        revoked_at: null,
      }));

      const result = await createPAT({ userId, label: "Temporary MCP", expiresInDays: 30 });

      expect(result.token.startsWith("pat_")).toBe(true);
      expect(insertSpy).toHaveBeenCalled();
      const callArgs = insertSpy.mock.calls[0][0];
      expect(callArgs.expiresAt).toBeInstanceOf(Date);

      insertSpy.mockRestore();
    });
  });

  describe("verifyPAT", () => {
    it("returns user_id for a valid active PAT and touches last_used_at", async () => {
      const userId = randomUUID();
      const tokenId = randomUUID();
      const rawToken = "pat_valid_token_xyz";
      const tokenHash = hashToken(rawToken);

      const mockRow: patRepo.PersonalAccessTokenRow = {
        id: tokenId,
        user_id: userId,
        token_hash: tokenHash,
        label: "Test Token",
        created_at: new Date().toISOString(),
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
      };

      const findSpy = vi.spyOn(patRepo, "findValidPersonalAccessTokenByHash").mockResolvedValue(mockRow);
      const touchSpy = vi.spyOn(patRepo, "touchPersonalAccessToken").mockResolvedValue();

      const verifiedUserId = await verifyPAT(rawToken);

      expect(verifiedUserId).toBe(userId);
      expect(findSpy).toHaveBeenCalledWith(tokenHash);
      expect(touchSpy).toHaveBeenCalledWith(tokenId);

      findSpy.mockRestore();
      touchSpy.mockRestore();
    });

    it("throws InvalidTokenError when PAT is not found or revoked/expired", async () => {
      const findSpy = vi.spyOn(patRepo, "findValidPersonalAccessTokenByHash").mockResolvedValue(null);

      await expect(verifyPAT("pat_invalid_or_revoked")).rejects.toBeInstanceOf(InvalidTokenError);

      findSpy.mockRestore();
    });
  });

  describe("listPATs & revokePAT", () => {
    it("lists PATs for a user", async () => {
      const userId = randomUUID();
      const mockList: patRepo.PersonalAccessTokenSummary[] = [
        {
          id: randomUUID(),
          user_id: userId,
          label: "Token 1",
          created_at: new Date().toISOString(),
          last_used_at: null,
          expires_at: null,
          revoked_at: null,
        },
      ];

      const listSpy = vi.spyOn(patRepo, "listPersonalAccessTokensForUser").mockResolvedValue(mockList);

      const result = await listPATs(userId);
      expect(result).toEqual(mockList);

      listSpy.mockRestore();
    });

    it("revokes PAT for a user", async () => {
      const userId = randomUUID();
      const tokenId = randomUUID();

      const revokeSpy = vi.spyOn(patRepo, "revokePersonalAccessTokenForUser").mockResolvedValue(true);

      const revoked = await revokePAT(userId, tokenId);
      expect(revoked).toBe(true);
      expect(revokeSpy).toHaveBeenCalledWith(userId, tokenId);

      revokeSpy.mockRestore();
    });
  });
});
