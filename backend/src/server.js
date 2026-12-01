import app from "./app.js";
import { config } from "./config.js";
import { initializeStorage, pool } from "./db.js";

await initializeStorage();
const server = app.listen(config.port, () => console.info(`MWRS API listening on port ${config.port}`));

server.on("error", error => {
  console.error("Server error:", error);
});

process.on("unhandledRejection", reason => {
  console.error("Unhandled rejection:", reason);
});

process.on("uncaughtException", error => {
  console.error("Uncaught exception:", error);
});

async function shutdown() {
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
