#!/usr/bin/env node
// Total ETO tools for Claude — the part that runs on a person's PC.
//
// This is a forwarder. It signs the person in with their SDC Microsoft account and
// passes each tool call to the Total ETO service in SDC Reports, which decides what
// that person may see and runs the query. It holds no SQL, no database login and no
// password; see README.md.
//
// Set by the extension's install settings (manifest.json):
//   SDC_REPORTS_URL   where SDC Reports is served, e.g. http://<reports-server>:4006
//   AZURE_TENANT_ID   SDC's Microsoft tenant
//   AZURE_CLIENT_ID   the "SDC Tools" app registration (the one the desktop shell uses)

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createHandlers } from "./lib/mcp-handlers.js";
import { createServiceClient } from "./lib/service-client.js";
import { createSignIn } from "./lib/sign-in.js";

// stderr only: stdout carries the MCP protocol.
const log = (message) => console.error(`[totaleto] ${message}`);

// Both are created on first use, so a missing setting is reported by the tool that
// needed it instead of stopping the extension before Claude can show anything.
let signIn = null;
const getToken = (options) => {
  signIn ??= createSignIn({ tenantId: process.env.AZURE_TENANT_ID, clientId: process.env.AZURE_CLIENT_ID });
  return signIn.getToken(options);
};

let service = null;
const getService = () => (service ??= createServiceClient({ baseUrl: process.env.SDC_REPORTS_URL, getToken }));
const client = {
  listTools: async () => getService().listTools(),
  callTool: async (name, args) => getService().callTool(name, args),
  whoAmI: async () => getService().whoAmI(),
};

const handlers = createHandlers({ client, log });

const server = new Server({ name: "totaleto-sdc", version: "2.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => handlers.listTools());
server.setRequestHandler(CallToolRequestSchema, (request) =>
  handlers.callTool(request.params.name, request.params.arguments ?? {}),
);

await server.connect(new StdioServerTransport());
