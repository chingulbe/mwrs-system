import "dotenv/config";

const localJwtSecret = "mwrs-local-development-secret-change-before-deployment-2026";
const port = Number(process.env.PORT || 3000);
const jwtSecret = process.env.JWT_SECRET || localJwtSecret;
if (!process.env.JWT_SECRET) console.warn("JWT_SECRET is unset; using a local development key. Set a private secret before deployment.");
if (process.env.JWT_SECRET && jwtSecret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters");

export const config = {
  port,
  databaseUrl: process.env.DATABASE_URL || null,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "8h",
  clientOrigins: (process.env.CLIENT_ORIGINS || [
    process.env.CLIENT_ORIGIN || `http://localhost:${port}`,
    ...(process.env.NODE_ENV === "production" ? [] : ["http://localhost:5500", "http://127.0.0.1:5500"])
  ].join(",")).split(",").map(origin => origin.trim()).filter(Boolean),
  get mail() {
    return {
      host: process.env.SMTP_HOST || "smtp.gmail.com",
      port: Number(process.env.SMTP_PORT || 465),
      secure: process.env.SMTP_SECURE === "true" || Number(process.env.SMTP_PORT) === 465,
      user: process.env.SMTP_USER || "",
      password: (process.env.SMTP_PASSWORD || "").replace(/\s+/g, ""),
      from: process.env.MAIL_FROM || (process.env.SMTP_USER ? `Mangao's Water Refilling Station <${process.env.SMTP_USER}>` : "Mangao's Water Refilling Station <no-reply@example.com>")
    };
  }
};