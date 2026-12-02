import { describe, it } from "node:test";
import { expect } from "expect";
import { asSchema } from "ai";
import { z } from "zod";
import {
  sanitizeMcpToolName,
  buildToolInputSchema,
  mcpTool,
} from "../../../../src/mcp/schema.ts";

describe("sanitizeMcpToolName", () => {
  it("passes through valid identifier characters", () => {
    expect(sanitizeMcpToolName("execute_sql")).toBe("execute_sql");
    expect(sanitizeMcpToolName("search123")).toBe("search123");
  });

  it("replaces special characters with underscores", () => {
    expect(sanitizeMcpToolName("foo-bar")).toBe("foo_bar");
    expect(sanitizeMcpToolName("foo.bar.baz")).toBe("foo_bar_baz");
    expect(sanitizeMcpToolName("foo:bar")).toBe("foo_bar");
  });

  it("collapses runs of underscores", () => {
    expect(sanitizeMcpToolName("foo--bar")).toBe("foo_bar");
    expect(sanitizeMcpToolName("foo___bar")).toBe("foo_bar");
  });

  it("strips leading and trailing underscores", () => {
    expect(sanitizeMcpToolName("_foo_")).toBe("foo");
    expect(sanitizeMcpToolName("__foo__")).toBe("foo");
    expect(sanitizeMcpToolName("---foo---")).toBe("foo");
  });
});

describe("buildToolInputSchema", () => {
  it("returns z.object with display_summary when input_schema is missing", () => {
    const schema = buildToolInputSchema(undefined);
    expect(schema).toBeInstanceOf(z.ZodObject);
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ display_summary: "Checking data" })).toEqual({
      display_summary: "Checking data",
    });
  });

  it("returns z.object with display_summary when properties is missing", () => {
    const schema = buildToolInputSchema({ required: ["x"] });
    expect(schema.parse({})).toEqual({});
    expect(Object.keys(schema.shape)).toEqual(["display_summary"]);
  });

  it("strips x-agent-* keys from model-facing schema", () => {
    const schema = buildToolInputSchema({
      properties: {
        sql: { type: "string" },
        "x-agent-conversation-id": { type: "string" },
        "x-agent-documents": { type: "array" },
      },
      required: ["sql"],
    });
    const shape = schema.shape;
    expect(Object.keys(shape).sort()).toEqual(["display_summary", "sql"]);
    expect("x-agent-conversation-id" in shape).toBe(false);
    expect("x-agent-documents" in shape).toBe(false);
  });

  it("marks non-required props as optional", () => {
    const schema = buildToolInputSchema({
      properties: {
        a: { type: "string" },
        b: { type: "string" },
      },
      required: ["a"],
    });
    expect(schema.parse({ a: "x" })).toEqual({ a: "x" });
    expect(() => schema.parse({})).toThrow();
  });

  it("treats no `required` as all-optional", () => {
    const schema = buildToolInputSchema({
      properties: { a: { type: "string" } },
    });
    expect(schema.parse({})).toEqual({});
  });

  it("propagates description from JSON Schema", () => {
    const schema = buildToolInputSchema({
      properties: {
        name: { type: "string", description: "User name" },
      },
      required: ["name"],
    });
    expect(schema.shape.name.description).toBe("User name");
  });
});

describe("buildToolInputSchema — primitive types", () => {
  it("string", () => {
    const s = buildToolInputSchema({
      properties: { x: { type: "string" } },
      required: ["x"],
    });
    expect(s.parse({ x: "ok" })).toEqual({ x: "ok" });
    expect(() => s.parse({ x: 1 })).toThrow();
  });

  it("number and integer both map to z.number", () => {
    const s = buildToolInputSchema({
      properties: { n: { type: "number" }, i: { type: "integer" } },
      required: ["n", "i"],
    });
    expect(s.parse({ n: 1.5, i: 2 })).toEqual({ n: 1.5, i: 2 });
    expect(() => s.parse({ n: "1", i: 2 })).toThrow();
  });

  it("boolean", () => {
    const s = buildToolInputSchema({
      properties: { b: { type: "boolean" } },
      required: ["b"],
    });
    expect(s.parse({ b: true })).toEqual({ b: true });
    expect(() => s.parse({ b: "true" })).toThrow();
  });

  it("null type accepts only null", () => {
    const s = buildToolInputSchema({
      properties: { n: { type: "null" } },
      required: ["n"],
    });
    expect(s.parse({ n: null })).toEqual({ n: null });
    expect(() => s.parse({ n: 0 })).toThrow();
  });
});

describe("buildToolInputSchema — array", () => {
  it("with items", () => {
    const s = buildToolInputSchema({
      properties: { xs: { type: "array", items: { type: "string" } } },
      required: ["xs"],
    });
    expect(s.parse({ xs: ["a", "b"] })).toEqual({ xs: ["a", "b"] });
    expect(() => s.parse({ xs: [1] })).toThrow();
  });

  it("without items falls back to z.array(z.unknown())", () => {
    const s = buildToolInputSchema({
      properties: { xs: { type: "array" } },
      required: ["xs"],
    });
    expect(s.parse({ xs: [1, "a", true] })).toEqual({ xs: [1, "a", true] });
  });
});

describe("buildToolInputSchema — nested object", () => {
  it("with properties", () => {
    const s = buildToolInputSchema({
      properties: {
        person: {
          type: "object",
          properties: {
            name: { type: "string" },
            age: { type: "integer" },
          },
          required: ["name"],
        },
      },
      required: ["person"],
    });
    expect(s.parse({ person: { name: "alice" } })).toEqual({ person: { name: "alice" } });
    expect(() => s.parse({ person: {} })).toThrow();
  });

  it("without properties falls back to z.record(z.string(), z.unknown())", () => {
    const s = buildToolInputSchema({
      properties: { meta: { type: "object" } },
      required: ["meta"],
    });
    expect(s.parse({ meta: { a: 1, b: "x" } })).toEqual({ meta: { a: 1, b: "x" } });
  });
});

describe("buildToolInputSchema — enum", () => {
  it("string enum maps to z.enum", () => {
    const s = buildToolInputSchema({
      properties: { color: { type: "string", enum: ["red", "blue"] } },
      required: ["color"],
    });
    expect(s.parse({ color: "red" })).toEqual({ color: "red" });
    expect(() => s.parse({ color: "green" })).toThrow();
  });

  it("mixed-type enum maps to union of literals", () => {
    const s = buildToolInputSchema({
      properties: { v: { enum: [1, "two", true] } },
      required: ["v"],
    });
    expect(s.parse({ v: 1 })).toEqual({ v: 1 });
    expect(s.parse({ v: "two" })).toEqual({ v: "two" });
    expect(s.parse({ v: true })).toEqual({ v: true });
    expect(() => s.parse({ v: "one" })).toThrow();
  });

  it("single-value enum maps to single literal", () => {
    const s = buildToolInputSchema({
      properties: { kind: { enum: ["only"] } },
      required: ["kind"],
    });
    expect(s.parse({ kind: "only" })).toEqual({ kind: "only" });
    expect(() => s.parse({ kind: "other" })).toThrow();
  });
});

describe("buildToolInputSchema — const", () => {
  it("maps const to z.literal", () => {
    const s = buildToolInputSchema({
      properties: { tag: { const: "fixed" } },
      required: ["tag"],
    });
    expect(s.parse({ tag: "fixed" })).toEqual({ tag: "fixed" });
    expect(() => s.parse({ tag: "other" })).toThrow();
  });

  it("preserves description on const", () => {
    const s = buildToolInputSchema({
      properties: { tag: { const: "x", description: "fixed tag" } },
      required: ["tag"],
    });
    expect(s.shape.tag.description).toBe("fixed tag");
  });
});

describe("buildToolInputSchema — anyOf / oneOf", () => {
  it("anyOf builds a union", () => {
    const s = buildToolInputSchema({
      properties: { v: { anyOf: [{ type: "string" }, { type: "number" }] } },
      required: ["v"],
    });
    expect(s.parse({ v: "x" })).toEqual({ v: "x" });
    expect(s.parse({ v: 1 })).toEqual({ v: 1 });
    expect(() => s.parse({ v: true })).toThrow();
  });

  it("oneOf builds a union", () => {
    const s = buildToolInputSchema({
      properties: { v: { oneOf: [{ type: "string" }, { type: "boolean" }] } },
      required: ["v"],
    });
    expect(s.parse({ v: "x" })).toEqual({ v: "x" });
    expect(s.parse({ v: false })).toEqual({ v: false });
  });

  it("an optional object (anyOf object or null) refuses a JSON string and tells the model object or null", () => {
    const inputSchema = {
      properties: {
        ui_args: { anyOf: [{ type: "object", additionalProperties: true }, { type: "null" }] },
      },
    };
    const s = buildToolInputSchema(inputSchema);
    expect(s.parse({ ui_args: { config: { view: "{}" } } })).toEqual({ ui_args: { config: { view: "{}" } } });
    expect(s.parse({ ui_args: null })).toEqual({ ui_args: null });
    expect(() => s.parse({ ui_args: '{"config": {}}' })).toThrow();
    const shown = asSchema(mcpTool("Update a widget", inputSchema).inputSchema).jsonSchema as {
      properties: Record<string, { anyOf: { type?: unknown }[] }>;
    };
    expect(shown.properties.ui_args.anyOf.map((branch) => branch.type)).toEqual(["object", "null"]);
  });

  it("single-element anyOf collapses to that schema", () => {
    const s = buildToolInputSchema({
      properties: { v: { anyOf: [{ type: "string" }] } },
      required: ["v"],
    });
    expect(s.parse({ v: "x" })).toEqual({ v: "x" });
  });
});

describe("buildToolInputSchema — nullable", () => {
  it("nullable: true marks the field as nullable", () => {
    const s = buildToolInputSchema({
      properties: { v: { type: "string", nullable: true } },
      required: ["v"],
    });
    expect(s.parse({ v: null })).toEqual({ v: null });
    expect(s.parse({ v: "x" })).toEqual({ v: "x" });
  });

  it("type array containing 'null' implies nullable", () => {
    const s = buildToolInputSchema({
      properties: { v: { type: ["string", "null"] } },
      required: ["v"],
    });
    expect(s.parse({ v: null })).toEqual({ v: null });
    expect(s.parse({ v: "x" })).toEqual({ v: "x" });
  });

  it("multi-type array (non-null) builds a union", () => {
    const s = buildToolInputSchema({
      properties: { v: { type: ["string", "number"] } },
      required: ["v"],
    });
    expect(s.parse({ v: "x" })).toEqual({ v: "x" });
    expect(s.parse({ v: 1 })).toEqual({ v: 1 });
    expect(() => s.parse({ v: true })).toThrow();
  });
});

describe("buildToolInputSchema — unknown / fallback", () => {
  it("missing type falls back to z.unknown()", () => {
    const s = buildToolInputSchema({
      properties: { v: {} },
    });
    expect(s.parse({ v: { whatever: 1 } })).toEqual({ v: { whatever: 1 } });
    expect(s.parse({})).toEqual({});
  });
});
