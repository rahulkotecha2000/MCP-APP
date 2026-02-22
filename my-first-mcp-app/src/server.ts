import { readFile } from "node:fs/promises";
import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";

const PORT = Number(process.env.PORT ?? 8000);
/** Public base URL of your app (e.g. https://your-subdomain.ngrok-free.app). Required for app submission. */
const WIDGET_DOMAIN = process.env.WIDGET_DOMAIN ?? "";
const WIDGET_URI = "ui://widget/world-time.html?v=2026-02-18-3";
const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

function nowInZone(timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date());
}

async function loadWidgetHtml(): Promise<string> {
  const widgetPath = new URL("./widget.html", import.meta.url);
  return readFile(widgetPath, "utf8");
}

const mcpServer = new McpServer({
  name: "world-time-widget-server",
  version: "0.1.0"
});

mcpServer.resource("world-time-widget", WIDGET_URI, async () => {
  console.log(`[mcp] resource read -> ${WIDGET_URI}`);
  const html = await loadWidgetHtml();

  return {
    contents: [
      {
        uri: WIDGET_URI,
        mimeType: WIDGET_MIME_TYPE,
        text: html,
        _meta: {
          "openai/widgetDescription": "Live dual clock showing India (IST) and New York time.",
          "openai/widgetPrefersBorder": true,
          "openai/widgetDomain": WIDGET_DOMAIN || undefined,
          "openai/widgetCSP": {
            connect_domains: [] as string[],
            resource_domains: WIDGET_DOMAIN ? [WIDGET_DOMAIN] : ([] as string[])
          },
          ui: {
            domain: WIDGET_DOMAIN || undefined,
            csp: {
              connectDomains: [],
              resourceDomains: WIDGET_DOMAIN ? [WIDGET_DOMAIN] : []
            }
          }
        }
      }
    ]
  };
});

mcpServer.registerTool(
  "show_world_time_widget",
  {
    description: "Show a live widget with current time in India (IST) and USA (New York).",
    inputSchema: {},
    _meta: {
      ui: {
        resourceUri: WIDGET_URI
      },
      "openai/outputTemplate": WIDGET_URI
    }
  },
  async () => {
    const generatedAt = new Date().toISOString();
    const indiaZone = "Asia/Kolkata";
    const newYorkZone = "America/New_York";

    const indiaNow = nowInZone(indiaZone);
    const newYorkNow = nowInZone(newYorkZone);

    const result = {
      content: [
          {
            type: "text",
            text:
              "Opening live world-time widget. Snapshot right now: " +
              `India (IST): ${indiaNow}; New York: ${newYorkNow}.`
          },
          {
            type: "resource_link",
            name: "world-time-widget",
            title: "World Time Widget",
            uri: WIDGET_URI,
            mimeType: WIDGET_MIME_TYPE,
            description: "Live dual clock showing India (IST) and New York time."
          }
        ],
        structuredContent: {
          generatedAt,
          clocks: [
          {
            label: "India (IST)",
            timeZone: indiaZone,
            initial: indiaNow
          },
          {
            label: "USA (New York)",
            timeZone: newYorkZone,
            initial: newYorkNow
          }
        ]
      },
      _meta: {
        "openai/outputTemplate": WIDGET_URI
      }
    };

    console.log("[mcp] tool result meta:", result._meta);
    return result;
  }
);

let transport: SSEServerTransport | undefined;

const httpServer = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (req.method === "GET" && url.pathname === "/mcp") {
      if (transport) {
        res.writeHead(409, { "Content-Type": "text/plain" });
        res.end("An MCP session is already active.");
        return;
      }

      transport = new SSEServerTransport("/mcp/messages", res);
      res.on("close", () => {
        transport = undefined;
      });

      await mcpServer.connect(transport);
      return;
    }

    if (req.method === "POST" && url.pathname === "/mcp/messages") {
      if (!transport) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("No active MCP session. Connect with GET /mcp first.");
        return;
      }

      await transport.handlePostMessage(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          {
            ok: true,
            name: "world-time-widget-server",
            mcp: "/mcp",
            message: "Use this MCP endpoint in ChatGPT Connectors."
          },
          null,
          2
        )
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  } catch (error) {
    console.error("Request failed:", error);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain" });
    }
    res.end("Internal server error");
  }
});

httpServer.listen(PORT, () => {
  console.log(`World Time MCP server listening on http://localhost:${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
});
