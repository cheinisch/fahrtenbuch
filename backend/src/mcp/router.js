import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

import { config } from "../config.js";
import { parseNetworkList } from "../lib/networks.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { findActiveToken, touchToken } from "../services/apiTokenService.js";
import { isMcpEnabled } from "../services/systemSettingsService.js";
import { networkDenial, requestClient } from "./access.js";
import { createMcpServer } from "./tools.js";

export const mcpRouter = Router();

const deny = (response, status, error, message) => response.status(status).json({ error, message });

function originAllowed(origin) {
  if (!origin) return true;
  const own = new URL(config.publicBaseUrl).origin;
  const configured = String(process.env.CORS_ORIGIN || "").split(",").map((value) => value.trim());
  return origin === own || configured.includes(origin);
}

// Reihenfolge: eingeschaltet → Netz → Origin → Limit → Token → Adressen des Tokens
mcpRouter.use((request, response, next) => {
  if (!isMcpEnabled()) return deny(response, 404, "FEATURE_DISABLED", "MCP ist auf diesem Server nicht aktiviert.");
  request.mcpClient = requestClient(request);
  const reason = networkDenial(request.mcpClient);
  if (reason) {
    console.warn(`MCP abgelehnt (${reason}): ${request.mcpClient.ip}`);
    return deny(response, 403, "NETWORK_NOT_ALLOWED", "Zugriff von dieser Adresse ist nicht erlaubt.");
  }
  if (!originAllowed(request.get("origin"))) return deny(response, 403, "ORIGIN_NOT_ALLOWED", "Dieser Origin ist nicht erlaubt.");
  next();
});

mcpRouter.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (request) => ipKeyGenerator(request.mcpClient.ip),
}));

mcpRouter.use(asyncHandler(async (request, response, next) => {
  const match = /^Bearer\s+(\S+)$/i.exec(request.get("authorization") || "");
  const token = match ? await findActiveToken(match[1]) : null;
  if (!token) {
    response.setHeader("WWW-Authenticate", "Bearer");
    return deny(response, 401, "UNAUTHORIZED", "Ein gültiges API-Token ist erforderlich.");
  }
  // Das Token kann den Rahmen der .env nur weiter einschränken
  if (networkDenial(request.mcpClient, parseNetworkList(token.allowed_networks))) {
    return deny(response, 403, "NETWORK_NOT_ALLOWED", "Dieses Token darf von dieser Adresse nicht verwendet werden.");
  }
  touchToken(token.id, request.mcpClient.ip).catch(() => {});
  request.apiToken = token;
  next();
}));

// Zustandslos: ein POST, eine JSON-Antwort
mcpRouter.post("/", asyncHandler(async (request, response) => {
  const server = createMcpServer(request.apiToken.user_id);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  response.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(request, response, request.body);
}));

mcpRouter.all("/", (_request, response) => {
  response.setHeader("Allow", "POST");
  deny(response, 405, "METHOD_NOT_ALLOWED", "MCP wird nur per POST angeboten.");
});
