// Call one of the server's tools from the command line, through the real MCP
// protocol (in-memory transport). Handy for debugging and for testing skills
// with agents that don't have the server registered.
//
//   npx tsx scripts/call.ts --list
//   npx tsx scripts/call.ts archidekt_get_deck '{"deck":"3949764","include_text":false}'

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

const [tool, json] = process.argv.slice(2);
const [clientT, serverT] = InMemoryTransport.createLinkedPair();
await createServer().connect(serverT);
const client = new Client({ name: "cli", version: "0" });
await client.connect(clientT);

if (!tool || tool === "--list") {
  const { tools } = await client.listTools();
  for (const t of tools) console.log(`${t.name}\n  ${t.description}\n  args: ${JSON.stringify(t.inputSchema.properties)}\n`);
} else {
  const res = (await client.callTool({ name: tool, arguments: json ? JSON.parse(json) : {} })) as {
    content: { text: string }[];
    isError?: boolean;
  };
  const text = res.content[0]?.text ?? "";
  if (res.isError) {
    console.error(`ERROR: ${text}`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(JSON.parse(text), null, 1));
  }
}
await client.close();
