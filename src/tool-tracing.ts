import { trace, SpanStatusCode } from "@opentelemetry/api";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const tracer = trace.getTracer("factorio-mcp-server");

/**
 * Pulls `source.kind` ("live" | "static") out of a tool's CallToolResult,
 * where present — every data-layer tool's JSON response includes this, but
 * it's read defensively (ping, blueprint, mod-portal results don't all have
 * it) rather than assumed. Never throws: a malformed/unexpected result
 * shape just means no attribute gets added, not a broken span.
 */
function extractSourceKind(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || !("content" in result)) return undefined;
  const content = (result as { content: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const first = content[0] as { type?: unknown; text?: unknown } | undefined;
  if (!first || first.type !== "text" || typeof first.text !== "string") return undefined;
  try {
    const parsed = JSON.parse(first.text) as { source?: { kind?: unknown } };
    return typeof parsed.source?.kind === "string" ? parsed.source.kind : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Monkey-patches `server.registerTool` so every tool registered on `server`
 * from this call forward is wrapped in an OTel span (`mcp.tool <name>`,
 * with tool name, success/failure, and source.kind attributes) — one patch
 * here rather than touching each of the ~18 individual server.registerTool()
 * call sites in server.ts (#30).
 *
 * registerTool's real type is a deeply overloaded generic (see the SDK's
 * mcp.d.ts); the wrapper below only touches the (name, config, cb) shape
 * structurally; and never distinguishes between overloads, so it's cast
 * back to `typeof server.registerTool` rather than re-declared. This is
 * safe because every actual call site is still type-checked against the
 * original signature — only the implementation the calls dispatch to changes.
 */
export function instrumentToolRegistration(server: McpServer): void {
  const originalRegisterTool = server.registerTool.bind(server);

  server.registerTool = ((name: string, config: unknown, cb: (...args: unknown[]) => unknown) => {
    const wrappedCb = (...args: unknown[]): unknown =>
      tracer.startActiveSpan(`mcp.tool ${name}`, async (span) => {
        span.setAttribute("mcp.tool.name", name);
        try {
          const result: unknown = await cb(...args);
          const sourceKind = extractSourceKind(result);
          if (sourceKind) span.setAttribute("factorio.source.kind", sourceKind);
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (error) {
          span.recordException(error as Error);
          span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
          throw error;
        } finally {
          span.end();
        }
      });
    return originalRegisterTool(name, config as never, wrappedCb as never);
  }) as typeof server.registerTool;
}
