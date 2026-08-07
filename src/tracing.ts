import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

/**
 * OpenTelemetry bootstrap, loaded via `node --import ./dist/tracing.js`
 * (see package.json start scripts and Dockerfile) so instrumentation
 * registers before express/http and any application code are imported —
 * required for the auto-instrumentations below to actually patch them (#30).
 *
 * Gated on HONEYCOMB_API_KEY: with no key set, this is a no-op rather than
 * starting an SDK that tries (and fails) to export to a default localhost
 * OTLP endpoint. Self-hosters who don't set the key get zero tracing
 * overhead. honeycomb-opentelemetry-node (Honeycomb's old Node distro) is
 * archived as of 2025-08-12 — this uses the vanilla OTel SDK + a standard
 * OTLP/HTTP exporter pointed at Honeycomb's ingest endpoint instead, which
 * is the currently-recommended path and needs no Honeycomb-specific SDK.
 */
const apiKey = process.env.HONEYCOMB_API_KEY;

if (apiKey) {
  // https://api.honeycomb.io (US, default) or https://api.eu1.honeycomb.io (EU).
  const honeycombEndpoint = process.env.HONEYCOMB_API_ENDPOINT ?? "https://api.honeycomb.io";

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? "factorio-mcp-server",
    }),
    traceExporter: new OTLPTraceExporter({
      url: `${honeycombEndpoint}/v1/traces`,
      headers: { "x-honeycomb-team": apiKey },
    }),
    // fs instrumentation is disabled: it emits a span per filesystem call
    // (this process reads static/data-raw-dump.json, locale files, etc.)
    // which is mostly noise here and a well-known source of overhead.
    instrumentations: [getNodeAutoInstrumentations({ "@opentelemetry/instrumentation-fs": { enabled: false } })],
  });

  sdk.start();

  const shutdown = (): void => {
    sdk
      .shutdown()
      .catch((error: unknown) => console.error("Error shutting down OpenTelemetry SDK:", error))
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  console.error("OpenTelemetry tracing enabled, exporting to", honeycombEndpoint);
} else {
  console.error("HONEYCOMB_API_KEY not set — tracing disabled");
}
