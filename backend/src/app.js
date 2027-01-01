import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import compression from "compression";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import morgan from "morgan";

import { config } from "./config.js";
import { pool } from "./database/pool.js";
import { isGravatarEnabled } from "./services/systemSettingsService.js";
import { adminRoutes } from "./routes/adminRoutes.js";
import { authRoutes } from "./routes/authRoutes.js";
import { oauthRoutes } from "./routes/oauthRoutes.js";
import { dashboardRoutes } from "./routes/dashboardRoutes.js";
import { expenseRoutes } from "./routes/expenseRoutes.js";
import { complianceRoutes } from "./routes/complianceRoutes.js";
import {
  adminDataRoutes,
  userDataExportRoutes,
  userDataImportRoutes,
} from "./routes/dataTransferRoutes.js";
import { healthRoutes } from "./routes/healthRoutes.js";
import { mapRoutes } from "./routes/mapRoutes.js";
import { odometerRoutes } from "./routes/odometerRoutes.js";
import { placeRoutes } from "./routes/placeRoutes.js";
import { reportRoutes } from "./routes/reportRoutes.js";
import {
  exportRoutes,
  importRoutes,
} from "./routes/importExportRoutes.js";
import {
  configRoutes,
  geocodingRoutes,
} from "./routes/serviceRoutes.js";
import { settingsRoutes } from "./routes/settingsRoutes.js";
import { statisticsRoutes } from "./routes/statisticsRoutes.js";
import { tagRoutes } from "./routes/tagRoutes.js";
import { trackingRoutes } from "./routes/trackingRoutes.js";
import { tripRoutes } from "./routes/tripRoutes.js";
import { userRoutes } from "./routes/userRoutes.js";
import { vehicleRoutes } from "./routes/vehicleRoutes.js";
import {
  errorHandler,
  notFoundHandler,
} from "./middleware/errorHandler.js";
import { mcpRouter } from "./mcp/router.js";
import { requestContext } from "./middleware/requestContext.js";
import { injectBaseHref, injectDemoMeta, stripBasePath } from "./lib/basePath.js";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const backendDirectory = path.resolve(currentDirectory, "..");
const showApiUi = ["true", "1", "yes", "on"].includes(
  String(process.env.SHOW_API_UI ?? process.env["show-api-ui"] ?? "")
    .trim()
    .toLowerCase(),
);
const swaggerCdn = "https://cdn.jsdelivr.net";

export const app = express();

app.disable("x-powered-by");

if (config.trustProxy) {
  app.set("trust proxy", 1);
}

// Muss vor allen Routen laufen: Requests unter dem Unterpfad werden auf "/" umgeschrieben
app.use(stripBasePath(config.basePath));
app.use(requestContext);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...(showApiUi ? [swaggerCdn] : [])],
        styleSrc: ["'self'", "'unsafe-inline'", ...(showApiUi ? [swaggerCdn] : [])],
        imgSrc: [
          "'self'",
          "data:",
          "blob:",
          // Gravatar nur, wenn die Instanz es erlaubt (Systemeinstellung, Fallback GRAVATAR_ENABLED).
          // Pro Anfrage ausgewertet, damit das Umschalten ohne Neustart wirkt.
          () => (isGravatarEnabled()
            ? "https://www.gravatar.com https://secure.gravatar.com https://*.gravatar.com"
            : "'self'"),
          "https://tile.openstreetmap.org",
          // Kartenstile „Hell“/„Dunkel“ (wie in der Android-App)
          "https://tiles.openfreemap.org",
        ],
        connectSrc: [
          "'self'",
          "https://tile.openstreetmap.org",
          "https://tiles.openfreemap.org",
        ],
        workerSrc: ["'self'", "blob:"],
        childSrc: ["'self'", "blob:"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
    crossOriginResourcePolicy: {
      policy: "cross-origin",
    },
  }),
);
app.use(compression());
app.use(morgan(config.env === "production" ? "combined" : "dev"));

if (process.env.CORS_ORIGIN) {
  app.use((request, response, next) => {
    const origin = request.get("origin");
    const allowedOrigins = process.env.CORS_ORIGIN.split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    if (origin && allowedOrigins.includes(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, X-Request-ID",
      );
      response.setHeader(
        "Access-Control-Allow-Methods",
        "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      );
    }

    if (request.method === "OPTIONS") {
      return response.status(204).end();
    }

    next();
  });
}

app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "RATE_LIMITED",
    message: "Zu viele Authentifizierungsversuche. Bitte versuche es später erneut.",
    details: null,
    requestId: null,
  },
});

// Digital Asset Links: verknüpft die Android-App mit dieser Domain, damit sie Passkeys
// (und gespeicherte Anmeldedaten) der Website verwenden darf: offizielle App plus konfigurierte.
app.get("/.well-known/assetlinks.json", (_request, response) => {
  const apps = config.androidApps;
  if (apps.length === 0) {
    response.status(404).json({ error: "ASSETLINKS_NOT_CONFIGURED" });
    return;
  }
  response.json(
    apps.map((androidApp) => ({
      relation: [
        "delegate_permission/common.handle_all_urls",
        "delegate_permission/common.get_login_creds",
      ],
      target: {
        namespace: "android_app",
        package_name: androidApp.packageName,
        sha256_cert_fingerprints: androidApp.certFingerprints,
      },
    })),
  );
});

app.get("/api/v1/language", async (_request,response,next) => {
  try {
    const result=await pool.query(`SELECT value FROM app_settings WHERE key='ui.defaultLanguage' LIMIT 1`);
    response.json({defaultLanguage:result.rows[0]?.value || "de",supportedLanguages:["de","en","da","es","fi","fr","it","nb","nl","pl","pt","sv"]});
  } catch(error){ next(error); }
});
// MCP-Zugang für KI-Clients (eigene Anmeldung per API-Token)
app.use("/mcp", mcpRouter);

app.use("/api/v1/health", healthRoutes);
app.use("/api/v1/map", mapRoutes);
app.use("/api/v1/auth/oauth", authLimiter, oauthRoutes);
app.use("/api/v1/auth", authLimiter, authRoutes);
app.use("/api/v1/users", userRoutes);
app.use("/api/v1/vehicles", vehicleRoutes);
app.use("/api/v1/odometer", odometerRoutes);
app.use("/api/v1/expenses", expenseRoutes);
app.use("/api/v1/places", placeRoutes);
app.use("/api/v1/reports", reportRoutes);
app.use("/api/v1/trips", tripRoutes);
app.use("/api/v1/tracking", trackingRoutes);
app.use("/api/v1/tags", tagRoutes);
app.use("/api/v1/dashboard", dashboardRoutes);
app.use("/api/v1/compliance", complianceRoutes);
app.use("/api/v1/statistics", statisticsRoutes);
app.use("/api/v1/config", configRoutes);
app.use("/api/v1/geocoding", geocodingRoutes);
app.use("/api/v1/settings", settingsRoutes);
app.use(
  "/api/v1/export",
  userDataExportRoutes,
);
app.use("/api/v1/export", exportRoutes);
app.use(
  "/api/v1/import",
  userDataImportRoutes,
);
app.use("/api/v1/import", importRoutes);
app.use(
  "/api/v1/admin/data",
  adminDataRoutes,
);
app.use("/api/v1/admin", adminRoutes);

const openApiCandidates = [
  path.resolve(backendDirectory, "openapi.yml"),
  "/app/api/openapi.yml",
  path.resolve(backendDirectory, "../api/openapi.yml"),
];
const openApiPath = openApiCandidates.find((candidate) => fs.existsSync(candidate));

if (showApiUi && openApiPath) {
  app.get("/api/v1/openapi.yml", (_request, response) => {
    response.type("application/yaml").sendFile(openApiPath);
  });

  app.get(["/api", "/api/", "/api/docs", "/api/docs/"], (_request, response) => {
    response.type("html").send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Fahrtenbuch API</title>
  <link rel="stylesheet" href="${swaggerCdn}/npm/swagger-ui-dist@5/swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${swaggerCdn}/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script src="${swaggerCdn}/npm/swagger-ui-dist@5/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function () {
      SwaggerUIBundle({
        url: "${config.basePath}/api/v1/openapi.yml",
        dom_id: "#swagger-ui",
        deepLinking: true,
        displayRequestDuration: true,
        persistAuthorization: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: "StandaloneLayout"
      });
    };
  </script>
</body>
</html>`);
  });
}

app.use("/api/v1", notFoundHandler);

if (fs.existsSync(config.staticDirectory)) {
  app.use(
    express.static(config.staticDirectory, {
      index: false,
      etag: true,
      maxAge: config.env === "production" ? "1h" : 0,
      setHeaders(response, filePath) {
        if (filePath.endsWith("index.html")) {
          response.setHeader("Cache-Control", "no-cache");
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    }),
  );

  // index.html bekommt <base href> mit dem Unterpfad; einmal gelesen reicht, die Datei ändert sich zur Laufzeit nicht.
  const indexPath = path.join(config.staticDirectory, "index.html");
  let indexHtml = null;

  app.get("/{*splat}", (_request, response, next) => {
    try {
      indexHtml ??= injectDemoMeta(
        injectBaseHref(fs.readFileSync(indexPath, "utf8"), config.basePath),
        config.demoStatusUrl,
        config.demoExpiresAt,
      );
    } catch (error) {
      return next(error);
    }
    response.setHeader("Cache-Control", "no-cache");
    response.type("html").send(indexHtml);
  });
} else {
  app.get("/", (_request, response) => {
    response.json({
      application: "Fahrtenbuch",
      version: config.version,
      build: config.build,
      api: "/api/v1",
      openapi: showApiUi && openApiPath ? "/api/v1/openapi.yml" : null,
    });
  });
}

app.use(errorHandler);
