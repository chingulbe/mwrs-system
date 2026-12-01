import bcrypt from "bcrypt";
import { pool, usesJsonStore } from "../db.js";
import { updateJsonStore } from "../jsonStore.js";

const required = ["BOOTSTRAP_ADMIN_NAME", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PHONE", "BOOTSTRAP_ADMIN_PASSWORD"];
const missing = required.filter(key => !process.env[key]);
if (missing.length) throw new Error(`Set these environment variables before running: ${missing.join(", ")}`);
if (process.env.BOOTSTRAP_ADMIN_PASSWORD.length < 12) throw new Error("Bootstrap admin password must be at least 12 characters.");

try {
  const hash = await bcrypt.hash(process.env.BOOTSTRAP_ADMIN_PASSWORD, 12);
  if (usesJsonStore()) {
    await updateJsonStore(data => {
      if (data.users.some(user => user.role === "admin")) throw new Error("An admin already exists; use the admin user-management API instead.");
      data.users.push({
        id: data.counters.user++, full_name: process.env.BOOTSTRAP_ADMIN_NAME,
        email: process.env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase(), phone: process.env.BOOTSTRAP_ADMIN_PHONE,
        password_hash: hash, role: "admin", address: null, photo_url: null, is_active: true,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString()
      });
    });
  } else {
    const existing = await pool.query("SELECT EXISTS (SELECT 1 FROM users WHERE role = 'admin') AS has_admin");
    if (existing.rows[0].has_admin) throw new Error("An admin already exists; use the admin user-management API instead.");
    await pool.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, lower($2), $3, $4, 'admin')`,
      [process.env.BOOTSTRAP_ADMIN_NAME, process.env.BOOTSTRAP_ADMIN_EMAIL.trim(), process.env.BOOTSTRAP_ADMIN_PHONE, hash]
    );
  }
  console.info("Bootstrap administrator created.");
} finally {
  await pool.end();
}