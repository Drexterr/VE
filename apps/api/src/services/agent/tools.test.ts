import { OperationSchema } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import { AGENT_TOOLS, toRawOperation } from "./tools.js";

describe("AGENT_TOOLS", () => {
  it("generates one tool per Operation variant, each with a name/description/schema", () => {
    expect(AGENT_TOOLS.length).toBe(OperationSchema.options.length);
    for (const tool of AGENT_TOOLS) {
      expect(tool.name).toBeTruthy();
      expect(tool.description).toBeTruthy();
      expect(tool.input_schema).toBeTypeOf("object");
    }
  });

  it("every generated tool name is a valid OperationSchema tool literal", () => {
    const validToolNames = new Set(OperationSchema.options.map((o) => (o.shape.tool as { value: string }).value));
    for (const tool of AGENT_TOOLS) {
      expect(validToolNames.has(tool.name)).toBe(true);
    }
  });

  it("input_schema omits the redundant 'tool' discriminant field", () => {
    const trimClipTool = AGENT_TOOLS.find((t) => t.name === "trim_clip");
    expect(trimClipTool).toBeDefined();
    const properties = (trimClipTool!.input_schema as { properties?: Record<string, unknown> }).properties ?? {};
    expect(Object.keys(properties)).not.toContain("tool");
    expect(Object.keys(properties)).toEqual(expect.arrayContaining(["clip_id", "new_in", "new_out"]));
  });
});

describe("toRawOperation", () => {
  it("reconstructs a valid raw operation that OperationSchema accepts", () => {
    const raw = toRawOperation("trim_clip", { clip_id: "c1", new_in: 0, new_out: 5 });
    const result = OperationSchema.safeParse(raw);
    expect(result.success).toBe(true);
  });

  it("reconstructs an operation OperationSchema correctly rejects when args are missing", () => {
    const raw = toRawOperation("trim_clip", { clip_id: "c1" }); // missing new_in/new_out
    const result = OperationSchema.safeParse(raw);
    expect(result.success).toBe(false);
  });
});
