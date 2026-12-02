import { describe, it, beforeEach } from "node:test";
import { expect } from "expect";
import { runAgentLoop } from "../../../src/agent/loop.ts";
import type {
  AgentTool,
  QueryRequest,
  SSEEvent,
  ToolMessage,
  UploadedDocument,
} from "../../../src/protocol/types.ts";
import {
  llmCallsTool,
  llmEmitsText,
  makeMockLlm,
  makeSpyMockLlm,
} from "../../helpers/mock-llm.ts";
import { collectGenerator } from "../../helpers/sse-reader.ts";
import { clearAllModuleState } from "../../helpers/clear-state.ts";
import { makeXlsx } from "../../helpers/make-xlsx.ts";
import { shippedDocumentsSchema } from "../../../mcp-server/src/tools/backend/documents/payload.ts";
import { z } from "zod";
import { getAllWidgets } from "../../../src/widgets/tiers.ts";

beforeEach(() => {
  clearAllModuleState();
});

function ragTools(): AgentTool[] {
  return [
    {
      name: "query_documents",
      server_id: "agent",
      url: "http://localhost:8787/mcp",
      description: "Search uploaded documents",
      input_schema: {
        properties: {
          query: { type: "string" },
          doc_ids: { type: "array", items: { type: "string" } },
          top_k: { type: "number" },
          "x-agent-conversation-id": { type: "string" },
          "x-agent-documents": { type: "array" },
        },
        required: ["query"],
      },
    },
    {
      name: "list_documents",
      server_id: "agent",
      url: "http://localhost:8787/mcp",
      description: "List uploaded documents",
      input_schema: {
        properties: {
          "x-agent-conversation-id": { type: "string" },
          "x-agent-documents": { type: "array" },
        },
      },
    },
    {
      name: "web_search",
      server_id: "agent",
      url: "http://localhost:8787/mcp",
      description: "Search the web",
      input_schema: { properties: { query: { type: "string" } }, required: ["query"] },
    },
  ];
}

function findExecuteAgentTool(events: SSEEvent[], toolName?: string): SSEEvent | undefined {
  for (const e of events) {
    if (e.event !== "copilotFunctionCall") continue;
    const data = e.data as { function?: string; input_arguments?: { tool_name?: string } };
    if (data.function !== "execute_agent_tool") continue;
    if (!toolName || data.input_arguments?.tool_name === toolName) return e;
  }
  return undefined;
}

function payload(e: SSEEvent): {
  tool_name: string;
  parameters: Record<string, unknown>;
  extra_state?: Record<string, unknown>;
} {
  const data = e.data as {
    input_arguments: { tool_name: string; parameters: Record<string, unknown> };
    extra_state?: Record<string, unknown>;
  };
  return {
    tool_name: data.input_arguments.tool_name,
    parameters: data.input_arguments.parameters,
    extra_state: data.extra_state,
  };
}

const SAMPLE_DOC: UploadedDocument = {
  id: "doc-foo",
  name: "Foo.txt",
  format: "txt",
  content_b64: Buffer.from("Foo Foo. Bar Bar.").toString("base64"),
};
const SECOND_DOC: UploadedDocument = {
  id: "doc-bar",
  name: "Bar.txt",
  format: "txt",
  content_b64: Buffer.from("Bar Bar. Baz Baz.").toString("base64"),
};

describe("document RAG — decoration on first query_documents call", () => {
  it("ships every uploaded doc once, including conversationId", async () => {
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "what does the doc say about foo?" }],
          tools: ragTools(),
          documents: [SAMPLE_DOC, SECOND_DOC],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(
          llmCallsTool("query_documents", { query: "foo summary", top_k: 3 }),
        ),
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-1",
      }),
    );
    const emit = findExecuteAgentTool(events, "query_documents");
    expect(emit).toBeDefined();
    const p = payload(emit!);
    expect(p.parameters["x-agent-conversation-id"]).toBe("conv-doc-1");
    const shipped = p.parameters["x-agent-documents"] as Array<{ id: string; name: string }>;
    expect(shipped).toBeDefined();
    expect(shipped.map((d) => d.id).sort()).toEqual(["doc-bar", "doc-foo"]);
    expect(p.extra_state).toMatchObject({
      documents_shipped: expect.arrayContaining(["doc-foo", "doc-bar"]),
    });
  });

  it("list_documents also receives the documents decoration", async () => {
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "what files do I have?" }],
          tools: ragTools(),
          documents: [SAMPLE_DOC],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(llmCallsTool("list_documents", {})),
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-1b",
      }),
    );
    const emit = findExecuteAgentTool(events, "list_documents");
    expect(emit).toBeDefined();
    const p = payload(emit!);
    expect(p.parameters["x-agent-conversation-id"]).toBe("conv-doc-1b");
    expect(p.parameters["x-agent-documents"]).toEqual([{ id: "doc-foo", name: "Foo.txt", format: "txt" }]);
    expect(p.extra_state?.documents_shipped).toBeUndefined();
  });

  it("unrelated MCP tools do not receive any document decoration", async () => {
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "fetch a page" }],
          tools: ragTools(),
          documents: [SAMPLE_DOC],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(llmCallsTool("web_search", { query: "example" })),
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-2",
      }),
    );
    const emit = findExecuteAgentTool(events, "web_search");
    expect(emit).toBeDefined();
    const p = payload(emit!);
    expect("x-agent-documents" in p.parameters).toBe(false);
    expect("x-agent-conversation-id" in p.parameters).toBe(false);
  });
});

describe("document RAG — delta shipping on subsequent calls", () => {
  it("does not re-ship docs already in extra_state.documents_shipped", async () => {
    const priorTool: ToolMessage = {
      role: "tool",
      function: "execute_agent_tool",
      input_arguments: { tool_name: "query_documents", server_id: "agent" },
      data: [{ items: [{ text: "(prior result)" }] }],
      extra_state: { documents_shipped: ["doc-foo"] },
    };
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [
            { role: "human", content: "search for bar this time" },
            priorTool,
          ],
          tools: ragTools(),
          documents: [SAMPLE_DOC, SECOND_DOC],
        } as unknown as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(
          llmCallsTool("query_documents", { query: "bar baz", top_k: 3 }),
        ),
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-3",
      }),
    );
    const emit = findExecuteAgentTool(events, "query_documents");
    expect(emit).toBeDefined();
    const p = payload(emit!);
    const shipped = p.parameters["x-agent-documents"] as Array<{ id: string }>;
    expect(shipped).toBeDefined();
    expect(shipped.map((d) => d.id)).toEqual(["doc-bar"]);
    expect(p.extra_state?.documents_shipped).toEqual(
      expect.arrayContaining(["doc-foo", "doc-bar"]),
    );
  });

  it("omits x-agent-documents entirely once everything has been shipped", async () => {
    const priorTool: ToolMessage = {
      role: "tool",
      function: "execute_agent_tool",
      input_arguments: { tool_name: "query_documents", server_id: "agent" },
      data: [{ items: [{ text: "(prior)" }] }],
      extra_state: { documents_shipped: ["doc-foo"] },
    };
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [
            { role: "human", content: "ask again" },
            priorTool,
          ],
          tools: ragTools(),
          documents: [SAMPLE_DOC],
        } as unknown as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(llmCallsTool("query_documents", { query: "foo" })),
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-4",
      }),
    );
    const p = payload(findExecuteAgentTool(events, "query_documents")!);
    expect("x-agent-documents" in p.parameters).toBe(false);
    expect(p.parameters["x-agent-conversation-id"]).toBe("conv-doc-4");
  });
});

describe("document RAG — x-agent-* never reaches the model", () => {
  it("query_documents tool surfaced to doGenerate has no x-agent-* keys", async () => {
    const spy = makeSpyMockLlm(llmEmitsText("ok"));
    await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "go" }],
          tools: ragTools(),
          documents: [SAMPLE_DOC],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: spy.model,
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-5",
      }),
    );
    const surfacedTools = spy.calls[0].tools as Record<string, unknown> | undefined;
    expect(surfacedTools).toBeDefined();
    for (const [name, t] of Object.entries(surfacedTools!)) {
      const props = (t as { inputSchema?: { jsonSchema?: { properties?: Record<string, unknown> } } })
        .inputSchema?.jsonSchema?.properties;
      if (!props) continue;
      for (const k of Object.keys(props)) {
        expect(`${name}.${k}: ${k.startsWith("x-agent-")}`).toBe(`${name}.${k}: false`);
      }
    }
  });
});

describe("document RAG — file-tier widget bridge", () => {
  it("lists fresh primary attachments without loading them or exposing other file widgets", async () => {
    const widget = (widget_id: string, name: string) => ({
      origin: "the backend", widget_id, name, description: "", params: [],
    });
    const request: QueryRequest = {
      messages: [{ role: "human", content: "Which files are attached?" }],
      tools: ragTools().filter((tool) => tool.name === "list_documents"),
      widgets: {
        primary: [
          { ...widget("file-a", "report.PDF"), metadata: { extension: "pdf?token=private" } },
          { ...widget("file-b", "notes.docx"), uuid: "instance-b" },
          widget("file-c", "revenue.csv"),
          widget("file-d", "chart.png"),
          widget("prices", "Not an upload.pdf"),
        ],
        secondary: [widget("file-dashboard", "dashboard.pdf")],
        extra: [widget("file-library", "library.pdf")],
      },
    };
    const spy = makeSpyMockLlm(llmCallsTool("list_documents", {}));
    const events = await collectGenerator(runAgentLoop({
      request, rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: getAllWidgets(request),
      workspaceState: null, conversationId: "alice:files",
    }));
    expect(events.filter((e) => e.event === "copilotFunctionCall")).toHaveLength(1);
    const call = payload(findExecuteAgentTool(events, "list_documents")!);
    expect(call.parameters["x-agent-documents"]).toEqual([
      { id: "file-a", name: "report.PDF", format: "pdf" },
      { id: "instance-b", name: "notes.docx", format: "docx" },
      { id: "file-c", name: "revenue.csv", format: "csv" },
      { id: "file-d", name: "chart.png", format: "png" },
    ]);
    expect(call.parameters["x-agent-conversation-id"]).toBe("alice:files");
    expect(call.extra_state?.documents_shipped).toBeUndefined();
    expect(JSON.stringify(spy.calls[0])).not.toMatch(/query_documents|token=private/);
  });

  it("PDF bytes from a file-* widget land in pendingDocuments and ship on next query_documents", async () => {
    const fileWidget = {
      uuid: "file-pdf-1",
      origin: "example",
      widget_id: "file-pdf-1",
      name: "report.pdf",
      description: "uploaded pdf",
      params: [],
      metadata: { extension: "pdf" },
    };
    const priorTool: ToolMessage = {
      role: "tool",
      function: "get_widget_data",
      input_arguments: { data_sources: [{ widget_uuid: "file-pdf-1" }] },
      data: [
        {
          items: [
            {
              content: Buffer.from("%PDF-1.4 stub").toString("base64"),
              data_format: { data_type: "pdf", filename: "report.pdf" },
            },
          ],
        },
      ],
    };
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [
            { role: "human", content: "summarize the report" },
            priorTool,
          ],
          tools: ragTools(),
          widgets: { primary: [fileWidget] },
        } as unknown as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(
          llmCallsTool("query_documents", { query: "summary of report" }),
        ),
        allWidgets: [fileWidget],
        workspaceState: null,
        conversationId: "conv-file-rag-1",
      }),
    );
    const emit = findExecuteAgentTool(events, "query_documents");
    expect(emit).toBeDefined();
    const p = payload(emit!);
    const shipped = p.parameters["x-agent-documents"] as Array<{
      id: string;
      name: string;
      format: string;
    }>;
    expect(shipped).toBeDefined();
    expect(shipped).toHaveLength(1);
    expect(shipped[0].id).toBe("file-pdf-1");
    expect(shipped[0].name).toBe("report.pdf");
    expect(shipped[0].format).toBe("pdf");
    expect(p.parameters["x-agent-conversation-id"]).toBe("conv-file-rag-1");
  });

  it("ships a widget file to a queued search after an intervening tool and a metadata-only listing", async () => {
    const widget = { uuid: "file-1", origin: "files", widget_id: "file-1", name: "report.pdf", description: "", params: [] };
    const url = "https://files.test/signed/report.pdf";
    const messages: QueryRequest["messages"] = [
      { role: "human", content: "List the files, then search the report" },
      { role: "tool", function: "get_widget_data", input_arguments: { data_sources: [{ widget_uuid: widget.uuid }] },
        data: [{ items: [{ url, data_format: { data_type: "pdf" } }] }] },
    ];
    const model = makeSpyMockLlm({
      toolCalls: [
        { toolName: "web_search", input: { query: "earnings" } },
        { toolName: "list_documents", input: {} },
        { toolName: "query_documents", input: { query: "earnings" } },
      ],
      finishReason: "tool-calls",
    });
    for (const toolName of ["web_search", "list_documents", "query_documents"]) {
      const events = await collectGenerator(runAgentLoop({
        request: { messages, tools: ragTools(), widgets: { primary: [widget] } },
        rawModelId: "openai:gpt-4o-mini", model: model.model, allWidgets: [widget],
        workspaceState: null, conversationId: "rag-three-posts",
      }));
      expect(events.filter((event) => event.event === "copilotFunctionCall")).toHaveLength(1);
      const call = payload(findExecuteAgentTool(events, toolName)!);
      const metadata = { id: widget.uuid, name: widget.name, format: "pdf" };
      if (toolName === "list_documents") {
        expect(call.parameters["x-agent-documents"]).toEqual([metadata]);
        expect(call.extra_state?.documents_shipped).toBeUndefined();
      }
      if (toolName === "query_documents") {
        expect(call.parameters["x-agent-documents"]).toEqual([{ ...metadata, url }]);
        expect(call.extra_state?.documents_shipped).toEqual([widget.uuid]);
      }
      messages.push({ role: "tool", function: "execute_agent_tool", input_arguments: { tool_name: toolName, server_id: "agent" },
        data: [{ items: [{ text: "ok" }] }], extra_state: call.extra_state });
    }
    expect(model.calls).toHaveLength(1);
  });

  it("ignores file-* widgets whose format is not RAG-eligible (csv stays out of pendingDocuments)", async () => {
    const csvFileWidget = {
      uuid: "file-csv-1",
      origin: "example",
      widget_id: "file-csv-1",
      name: "data.csv",
      description: "csv file widget",
      params: [],
      metadata: { extension: "csv" },
    };
    const priorTool: ToolMessage = {
      role: "tool",
      function: "get_widget_data",
      input_arguments: { data_sources: [{ widget_uuid: "file-csv-1" }] },
      data: [
        {
          items: [
            { content: "a,b\n1,2", data_format: { data_type: "csv" } },
          ],
        },
      ],
    };
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [
            { role: "human", content: "what is in the csv?" },
            priorTool,
          ],
          tools: ragTools(),
          widgets: { primary: [csvFileWidget] },
        } as unknown as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeMockLlm(
          llmCallsTool("query_documents", { query: "csv content" }),
        ),
        allWidgets: [csvFileWidget],
        workspaceState: null,
        conversationId: "conv-file-rag-2",
      }),
    );
    const emit = findExecuteAgentTool(events, "query_documents");
    const p = payload(emit!);
    expect("x-agent-documents" in p.parameters).toBe(false);
  });
});

describe("document RAG — uploaded docs section in system prompt", () => {
  it("model sees a description of attached documents and the query_documents tool", async () => {
    const spy = makeSpyMockLlm(llmEmitsText("ok"));
    await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "tell me about the doc" }],
          tools: ragTools(),
          documents: [SAMPLE_DOC],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: spy.model,
        allWidgets: [],
        workspaceState: null,
        conversationId: "conv-doc-6",
      }),
    );
    expect(spy.calls.length).toBeGreaterThan(0);
    const messages = spy.calls[0].messages as Array<{ role: string; content: unknown }>;
    const sys = messages.find((m) => m.role === "system");
    expect(sys).toBeDefined();
    const sysContent = typeof sys!.content === "string"
      ? sys!.content
      : JSON.stringify(sys!.content);
    expect(sysContent).toContain("Uploaded Documents");
    expect(sysContent).toContain("Foo.txt");
    expect(sysContent).toContain("query_documents");
  });
});

describe("visual widget sources", () => {
  const image = { name: "Contribution chart", origin: "Workspace", widget_id: "chart", uuid: "widget-1", description: "", params: [] };
  const artifact = { ...image, name: "Summary", uuid: "chat-artifact:c:summary", widget_id: "chat-artifact:c:summary", widget_type: "html" };
  const sheet = { ...image, name: "Sales", uuid: "file-sales", widget_id: "file-sales" };

  function toolsWithSearch(images: boolean) {
    const tools = ragTools();
    const properties = tools[0].input_schema!.properties!;
    properties["x-agent-documents"] = z.toJSONSchema(shippedDocumentsSchema.unwrap());
    if (images) properties["x-agent-image-search"] = { type: "boolean", const: true };
    return tools;
  }

  it("ships a signed dashboard image and original UTF-8 artifact markup without sending either to the chat model", async () => {
    const markup = "<figure><img src='data:image/png;base64,iVBORw0KGgo='><figcaption>Überblick</figcaption></figure>";
    const url = "https://images.test/chart.jpg?Signature=private";
    const message: ToolMessage = {
      role: "tool", function: "get_widget_data", input_arguments: { data_sources: [image, artifact].map(({ uuid }) => ({ widget_uuid: uuid })) },
      data: [{ items: [{ url, data_format: { data_type: "jpg" } }] },
        { items: [{ content: markup, data_format: { data_type: "object", parse_as: "html" } }] }],
    };
    const spy = makeSpyMockLlm(llmCallsTool("query_documents", { query: "which contribution is largest?" }));
    const events = await collectGenerator(runAgentLoop({
      request: { messages: [{ role: "human", content: "Read the chart and summary" }, message], tools: toolsWithSearch(true) },
      rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [image, artifact], workspaceState: null, conversationId: "visual-sources",
    }));
    const docs = payload(findExecuteAgentTool(events, "query_documents")!).parameters["x-agent-documents"];
    expect(shippedDocumentsSchema.parse(docs)).toEqual([
      { id: image.uuid, name: image.name, format: "jpeg", url },
      { id: artifact.uuid, name: artifact.name, format: "html", content_b64: Buffer.from(markup).toString("base64") },
    ]);
    const prompt = JSON.stringify(spy.calls[0].messages);
    expect(prompt).toContain(image.uuid);
    expect(prompt).toContain(artifact.uuid);
    expect(prompt).not.toMatch(/Signature=|iVBORw0KGgo|<figure>|image_url/);
  });

  it("keeps direct image input when the offered search server only indexes text", async () => {
    const b64 = "R0lGODlhAQABAAAAACw=";
    const message: ToolMessage = {
      role: "tool", function: "get_widget_data", input_arguments: { data_sources: [{ widget_uuid: image.uuid }] },
      data: [{ items: [{ content: b64, data_format: { data_type: "gif" } }] }],
    };
    const spy = makeSpyMockLlm(llmCallsTool("query_documents", { query: "other sources" }));
    const events = await collectGenerator(runAgentLoop({
      request: { messages: [{ role: "human", content: "Compare this image with other files" }, message], tools: toolsWithSearch(false) },
      rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [image], workspaceState: null, conversationId: "direct-image",
    }));
    expect(JSON.stringify(spy.calls[0].messages)).toContain("image/gif");
    expect(payload(findExecuteAgentTool(events, "query_documents")!).parameters["x-agent-documents"]).toBeUndefined();
  });

  it("keeps raster uploads readable through the legacy documents field when visual search is disabled", async () => {
    const svg = Buffer.from("<svg></svg>").toString("base64");
    const spy = makeSpyMockLlm(llmEmitsText("Image received"));
    await collectGenerator(runAgentLoop({
      request: { messages: [{ role: "human", content: "Read the uploads" }], documents: [
        { id: "image", name: "figure.png", format: "png", content_b64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" },
        { id: "drawing", name: "figure.svg", format: "svg", content_b64: svg },
      ] },
      rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [], workspaceState: null, conversationId: "direct-uploads",
    }));
    const prompt = JSON.stringify(spy.calls[0].messages);
    expect(prompt).toContain("image/png");
    expect(prompt).toContain("Reading SVG requires visual search.");
    expect(prompt).not.toContain(svg);
  });

  it("indexes SVG only on a visual search server and keeps its markup outside the chat model", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>isolated source</text></svg>').toString("base64");
    const message: ToolMessage = {
      role: "tool", function: "get_widget_data", input_arguments: { data_sources: [{ widget_uuid: image.uuid }] },
      data: [{ items: [{ content: svg, data_format: { data_type: "image/svg+xml" } }] }],
    };
    for (const enabled of [false, true]) {
      const spy = makeSpyMockLlm(llmCallsTool("query_documents", { query: "figure" }));
      const events = await collectGenerator(runAgentLoop({
        request: { messages: [{ role: "human", content: "Read the figure" }, message], tools: toolsWithSearch(enabled) },
        rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [image], workspaceState: null, conversationId: "svg-source",
      }));
      const doc = payload(findExecuteAgentTool(events, "query_documents")!).parameters["x-agent-documents"];
      if (enabled) expect(doc).toEqual([{ id: image.uuid, name: image.name, format: "svg", content_b64: svg }]);
      else expect(doc).toBeUndefined();
      expect(JSON.stringify(spy.calls[0].messages)).not.toContain(svg);
    }
  });

  it("identifies a previously searched source on the next turn and queries the index without renewing the file link", async () => {
    const spy = makeSpyMockLlm(llmCallsTool("query_documents", { query: "what is the total?", doc_ids: [image.uuid] }));
    const events = await collectGenerator(runAgentLoop({
      request: {
        messages: [
          { role: "human", content: "What is the label?" },
          { role: "tool", function: "execute_agent_tool", input_arguments: { tool_name: "query_documents" }, data: [{ items: [{ text: JSON.stringify({ $agent_kind: "citation", citation: { type: "document", id: image.uuid, uri: "agent-doc://image", title: image.name } }) }] }], extra_state: { documents_shipped: [image.uuid] } },
          { role: "ai", content: "Contribution." },
          { role: "human", content: "What is the total?" },
        ],
        widgets: { primary: [{ ...image, metadata: { extension: "png" } }] }, tools: toolsWithSearch(true),
      },
      rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [image], workspaceState: null, conversationId: "persisted-image",
    }));
    expect(JSON.stringify(spy.calls[0].messages)).toContain("search directly with doc_ids");
    const params = payload(findExecuteAgentTool(events, "query_documents")!).parameters;
    expect(params.doc_ids).toEqual([image.uuid]);
    expect(params["x-agent-documents"]).toBeUndefined();
  });

  it("resends only failed sources after a partial ingestion and marks only successful hits as searchable", async () => {
    const uploaded = { ...SAMPLE_DOC, id: image.uuid, format: "png" as const };
    const error = { $agent_kind: "error", error: { code: "DOCUMENT_INGEST_FAILED", documentId: image.uuid, message: "Provider request failed", retryable: true } };
    const hit = { $agent_kind: "citation", citation: { type: "document", id: SECOND_DOC.id, title: "Other notes", uri: "agent-doc://other" } };
    const prior: ToolMessage = {
      role: "tool", function: "execute_agent_tool", input_arguments: { tool_name: "query_documents" },
      data: [{ items: [{ content: JSON.stringify([error, hit].map((item) => ({ type: "text", text: JSON.stringify(item) }))) }] }],
      extra_state: { documents_shipped: [uploaded.id, SECOND_DOC.id] },
    };
    const spy = makeSpyMockLlm(llmCallsTool("query_documents", { query: "retry", doc_ids: [uploaded.id] }));
    const events = await collectGenerator(runAgentLoop({
      request: { messages: [{ role: "human", content: "Search my sources" }, prior], tools: toolsWithSearch(true), documents: [uploaded, SECOND_DOC], widgets: { primary: [image] } },
      rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [image], workspaceState: null, conversationId: "partial-index",
    }));
    expect(payload(findExecuteAgentTool(events, "query_documents")!).parameters["x-agent-documents"]).toEqual([uploaded]);
    expect(JSON.stringify(spy.calls[0].messages)).not.toContain("search directly with doc_ids");
  });

  it("keeps first-sheet SQL rows and ships the workbook to a search server that advertises XLSX", async () => {
    const content = (await makeXlsx([{ region: "Alberta", units: 93 }])).toString("base64");
    const message: ToolMessage = {
      role: "tool", function: "get_widget_data", input_arguments: { data_sources: [{ widget_uuid: sheet.uuid }] },
      data: [{ items: [{ content, data_format: { data_type: "xlsx" } }] }],
    };
    const spy = makeSpyMockLlm(llmCallsTool("query_documents", { query: "workbook figures" }));
    const events = await collectGenerator(runAgentLoop({
      request: { messages: [{ role: "human", content: "Read the workbook" }, message], tools: toolsWithSearch(false) },
      rawModelId: "openai:gpt-4o-mini", model: spy.model, allWidgets: [sheet], workspaceState: null, conversationId: "workbook-sources",
    }));
    expect(payload(findExecuteAgentTool(events, "query_documents")!).parameters["x-agent-documents"]).toEqual([
      { id: sheet.uuid, name: sheet.name, format: "xlsx", content_b64: content },
    ]);
    const prompt = JSON.stringify(spy.calls[0].messages);
    expect(prompt).toContain("Alberta");
    expect(prompt).toContain("execute_sql");
    expect(prompt).not.toContain(content);
  });
});
