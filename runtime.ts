// imports
import { Composio } from "@composio/core";
import { OpenAIAgentsProvider } from "@composio/openai-agents";
import { Agent, type SDKAgent } from "@cursor/sdk";
import type { McpServerConfig } from "@cursor/sdk";

export const DEFAULT_USER_ID = process.env.COMPOSIO_USER_ID ?? "user_123";

// cached agent per composio session
export type UserRuntime = {
  userId: string;
  sessionId: string;
  toolsCount: number;
  agent: SDKAgent;
};

const runtimes = new Map<string, UserRuntime>();

// api key sanity check
export function getComposioApiKey(): string {
  const apiKey = process.env.COMPOSIO_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing COMPOSIO_API_KEY in .env");
  if (apiKey.startsWith("ck_")) {
    throw new Error(
      "COMPOSIO_API_KEY looks like a Connect/MCP consumer key (ck_…). " +
        "Use your project API key from composio.dev → Settings → API Keys.",
    );
  }
  return apiKey;
}

// require env var or throw
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env`);
  return value;
}

// composio client
const composio = new Composio({
  apiKey: getComposioApiKey(),
  provider: new OpenAIAgentsProvider(),
});

// map composio session mcp to cursor sdk config
function composioMcpConfig(session: {
  mcp: { type: "http" | "sse"; url: string; headers?: Record<string, string> | undefined };
}): McpServerConfig {
  const base = { url: session.mcp.url };
  const headers = session.mcp.headers;
  if (session.mcp.type === "sse") {
    return headers ? { type: "sse", ...base, headers } : { type: "sse", ...base };
  }
  return headers ? { type: "http", ...base, headers } : { type: "http", ...base };
}

// create cursor agent with composio mcp
async function createCursorAgent(session: {
  mcp: { type: "http" | "sse"; url: string; headers?: Record<string, string> | undefined };
}): Promise<SDKAgent> {
  return Agent.create({
    apiKey: requireEnv("CURSOR_API_KEY"),
    model: { id: "composer-2" },
    mcpServers: { composio: composioMcpConfig(session) },
    local: { cwd: process.cwd() },
  });
}

// composio session + agent cache
export async function getOrCreateRuntime(
  userId: string,
  sessionId?: string,
): Promise<UserRuntime> {
  if (sessionId) {
    const cached = runtimes.get(sessionId);
    if (cached) return cached;
  }

  const session = sessionId
    ? await composio.use(sessionId)
    : await composio.create(userId);

  const tools = await session.tools();
  const toolsCount = Array.isArray(tools) ? tools.length : 0;
  const agent = await createCursorAgent(session);

  const runtime: UserRuntime = {
    userId,
    sessionId: session.sessionId,
    toolsCount,
    agent,
  };

  runtimes.set(session.sessionId, runtime);
  return runtime;
}

// dispose agents on shutdown
export async function disposeAllAgents(): Promise<void> {
  const seen = new Set<SDKAgent>();
  for (const runtime of runtimes.values()) {
    if (seen.has(runtime.agent)) continue;
    seen.add(runtime.agent);
    await runtime.agent[Symbol.asyncDispose]();
  }
  runtimes.clear();
}
