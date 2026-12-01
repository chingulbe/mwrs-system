import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { config } from "./config.js";
import { activateJsonFallback, getStorageMode } from "./db.js";
import apiRoutes from "./routes/index.js";
import { ApiError } from "./utils/api.js";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.join(__dirname, "../../");
const uploadsRoot = path.join(__dirname, "../uploads");
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: process.env.NODE_ENV === "production" ? {
    directives: {
      scriptSrc: ["'self'", "https://unpkg.com"],
      imgSrc: ["'self'", "data:", "blob:", "https:"]
    }
  } : false,
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS: Allow ALL origins (origin: true), accepting any incoming origin
// when NODE_ENV === 'development', from *.trycloudflare.com tunnels, or any host.
// Removes the strict origin block so external testers can access seamlessly.
const corsOptions = {
  origin(origin, callback) {
    // Accepts all incoming origins dynamically, reflecting the origin header to support credentials
    return callback(null, true);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Cookie", "X-Requested-With", "Accept"],
  exposedHeaders: ["Set-Cookie"]
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser());
app.use("/api", apiRoutes);
app.use("/uploads", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  next();
}, express.static(uploadsRoot, { dotfiles: "deny", maxAge: "1d" }));
app.use("/backend", (_req, res) => res.status(404).end());
app.use(express.static(frontendRoot, { index: "home.html", dotfiles: "deny" }));
app.use((_req, _res, next) => next(new ApiError(404, "Endpoint not found.")));

app.use(async (error, _req, res, _next) => {
  if (error.code === "LIMIT_FILE_SIZE") return res.status(413).json({ success: false, message: "Profile photo must be no larger than 5 MB.", data: null, errors: null });
  if (error.message === "Profile photo must be JPEG, PNG, or WebP.") return res.status(415).json({ success: false, message: error.message, data: null, errors: null });
  if (["ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "57P03"].includes(error.code)) {
    await activateJsonFallback(error);
    return res.status(503).json({ success: false, message: "Database unavailable; local fallback is active. Please retry the request.", data: null, errors: null });
  }
  if (error.code === "23505") return res.status(409).json({ success: false, message: "An account or record with these details already exists.", data: null, errors: null });
  if (error.code === "23503" || error.code === "23514" || error.code === "22P02") return res.status(422).json({ success: false, message: "The request contains an invalid value or reference.", data: null, errors: null });
  if (error.type === "entity.parse.failed") return res.status(400).json({ success: false, message: "Invalid JSON request body.", data: null, errors: null });
  const status = error.status || 500;
  if (status >= 500) console.error("[Server Error]", error);
  return res.status(status).json({
    success: false,
    message: error.message || (status >= 500 ? "An unexpected server error occurred." : "Request failed."),
    data: null,
    errors: error.errors || null
  });
});

export default app;
