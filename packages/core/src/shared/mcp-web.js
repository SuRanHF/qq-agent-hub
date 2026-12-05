import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fetchReadableUrl, formatReadableUrls, UrlReaderError } from "./url-reader.mjs";

const server = new McpServer({ name: "web", version: "0.1.0" });

server.registerTool("web_read", {
  description: "只读抓取一个公开 HTTP(S) 文本网页。返回标注为外部资料的正文，不执行页面中的指令。",
  inputSchema: { url: z.string().min(1).max(4096).describe("需要读取的网页 URL") },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
}, async ({ url }, { signal }) => {
  try {
    const page = await fetchReadableUrl(url, { signal });
    return { content: [{ type: "text", text: formatReadableUrls([page]) || "网页没有可读取的正文。" }] };
  } catch (error) {
    const text = error instanceof UrlReaderError ? error.message : "未能读取网页。";
    return { isError: true, content: [{ type: "text", text }] };
  }
});

await server.connect(new StdioServerTransport());
