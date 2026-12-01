import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import bcrypt from "bcrypt";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dataFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".data", "mwrs-store.json");

function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.startsWith("63") ? `0${digits.slice(2)}` : digits;
}

function createInitialState() {
  return {
    station_open: true,
    users: [],
    addresses: [],
    products: [
      { id: 1, name: "Big Slim Gallon", pickup_price: 30, delivery_price: 35, container_type: "Slim", volume_in_gallons: 5, is_active: true },
      { id: 2, name: "Round Gallon", pickup_price: 30, delivery_price: 35, container_type: "Round", volume_in_gallons: 5, is_active: true },
      { id: 3, name: "Mini Slim Gallon", pickup_price: 15, delivery_price: 18, container_type: "Mini", volume_in_gallons: 3, is_active: true },
      { id: 4, name: "7 Liters Bottle", pickup_price: 12, delivery_price: 15, container_type: "Bottle", volume_in_gallons: 1.85, is_active: true },
      { id: 5, name: "8-10 Liters Bottle", pickup_price: 14, delivery_price: 17, container_type: "Bottle", volume_in_gallons: 2.38, is_active: true }
    ],
    orders: [],
    damageReports: [],
    attendance_logs: [],
    ratings: [],
    notifications: [],
    email_verification_codes: [],
    borrowed_containers: [],
    tank_status: { id: 1, tank_capacity: 60, current_level: 60, low_level_threshold_pct: 15, total_produced_today: 0, last_refilled_at: null, updated_by_washer_id: null },
    tank_logs: [],
    inventory: [
      { id: 1, item_code: "caps", item_name: "Bottle caps", quantity: 200, min_stock: 10, max_stock: 500 },
      { id: 2, item_code: "seals", item_name: "Safety seals", quantity: 200, min_stock: 10, max_stock: 500 },
      { id: 3, item_code: "covers", item_name: "Gallon covers", quantity: 150, min_stock: 5, max_stock: 250 },
      { id: 4, item_code: "Slim", item_name: "Slim gallons", quantity: 50, min_stock: 20, max_stock: 100 },
      { id: 5, item_code: "Round", item_name: "Round gallons", quantity: 50, min_stock: 20, max_stock: 100 },
      { id: 6, item_code: "Mini", item_name: "Mini gallons", quantity: 30, min_stock: 5, max_stock: 100 },
      { id: 7, item_code: "Bottle", item_name: "Refill bottles", quantity: 40, min_stock: 5, max_stock: 100 }
    ],
    inventory_seeded: true,
    expenses: [],
    payroll_config: [],
    lab_tests: [],
    container_return_requests: [],
    password_reset_codes: [],
    counters: { user: 1, address: 1, order: 1, attendance_log: 1, borrowed: 1, tank_log: 1, rating: 1, notification: 1, verification: 1, container_return_request: 1, lab_test: 1, damage_report: 1 }
  };
}

let state;
let initialization;
let writes = Promise.resolve();

async function persist() {
  await mkdir(dirname(dataFile), { recursive: true });
  const temporaryFile = `${dataFile}.${process.pid}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(state, null, 2), "utf8");
  await rename(temporaryFile, dataFile);
}

export async function initializeJsonStore() {
  if (!initialization) {
    initialization = (async () => {
      let changed = false;
      try {
        const initial = createInitialState();
        const stored = JSON.parse(await readFile(dataFile, "utf8"));
        const needsInventorySeed = stored.inventory_seeded !== true;
        state = { ...initial, ...stored };
        state.counters = { ...initial.counters, ...(stored.counters || {}) };
        for (const key of ["ratings", "notifications", "email_verification_codes", "attendance_logs", "container_return_requests", "lab_tests", "borrowed_containers", "damageReports"]) {
          if (!Array.isArray(state[key])) state[key] = [];
        }
        const inventoryHadStock = Array.isArray(stored.inventory) && stored.inventory.some(item => Number(item.quantity) > 0);
        if (!Array.isArray(state.inventory)) {
          state.inventory = initial.inventory;
          changed = true;
        }
        for (const item of initial.inventory) {
          if (!state.inventory.some(existing => existing.item_code === item.item_code)) {
            state.inventory.push(item);
            changed = true;
          }
        }
        if (needsInventorySeed) {
          if (!inventoryHadStock) {
            for (const seed of initial.inventory) {
              const item = state.inventory.find(existing => existing.item_code === seed.item_code);
              if (item) item.quantity = seed.quantity;
            }
          }
          state.inventory_seeded = true;
          changed = true;
        }
        for (const borrowed of state.borrowed_containers) {
          if (borrowed.returned_quantity === undefined) {
            borrowed.returned_quantity = borrowed.is_returned ? Number(borrowed.quantity) || 0 : 0;
            changed = true;
          }
          if (!borrowed.source) {
            borrowed.source = borrowed.order_id == null ? "Walk-in" : "Online Order";
            changed = true;
          }
          if (borrowed.customer_id == null && borrowed.customer_phone) {
            const customer = state.users.find(user =>
              user.role === "customer" && normalizePhone(user.phone) === normalizePhone(borrowed.customer_phone)
            );
            if (customer) {
              borrowed.customer_id = customer.id;
              changed = true;
            }
          }
        }
        for (const order of state.orders) {
          if (typeof order.inventoryDeducted === "boolean") continue;
          order.inventoryDeducted = order.inventory_deducted === true ||
            ["Ready", "Out for Delivery", "Delivered", "Completed"].includes(order.status);
          changed = true;
        }
        for (const order of state.orders) {
          if (!order.container_mode) {
            order.container_mode = String(order.container_option || "").toLowerCase().includes("borrow") ? "borrow" : "own";
            changed = true;
          }
          if (typeof order.container_stock_deducted !== "boolean") {
            order.container_stock_deducted = order.container_mode === "borrow" && order.inventoryDeducted === true;
            changed = true;
          }
        }
        for (const order of state.orders) {
          if (order.container_option !== "Borrow" ||
              state.borrowed_containers.some(record => String(record.order_id) === String(order.id))) continue;
          const product = state.products.find(item => Number(item.id) === Number(order.product_id));
          if (!product) continue;
          const customer = state.users.find(user => Number(user.id) === Number(order.customer_id));
          state.borrowed_containers.push({
            id: state.counters.borrowed++,
            customer_id: order.customer_id == null ? null : Number(order.customer_id),
            order_id: order.id,
            customer_name: order.customer_name || customer?.full_name || "Customer",
            customer_phone: customer?.phone || order.customer_phone || null,
            container_size: product.container_type,
            quantity: Number(order.quantity),
            date_borrowed: order.created_at || new Date().toISOString(),
            returned_quantity: 0,
            is_returned: false,
            date_returned: null,
            source: "Online Order"
          });
          changed = true;
        }
        if (state.tank_status.low_level_threshold_pct === undefined) state.tank_status.low_level_threshold_pct = 15;
        for (const user of state.users) if (user.is_verified === undefined) user.is_verified = true;
        changed = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        state = createInitialState();
        changed = true;
      }

      const defaultStaff = [
        { full_name: "Andrea Cruz", email: "admin@mwrs.ph", phone: "09995184557", password: "admin123", role: "admin", address: "Mangao Station" },
        { full_name: "Ben Flores", email: "washer@mwrs.ph", phone: "09181234567", password: "washer123", role: "washer", address: "Mangao Station" },
        { full_name: "Carlo Reyes", email: "rider@mwrs.ph", phone: "09170000001", password: "rider123", role: "rider", address: "Quezon City" }
      ];

      for (const staff of defaultStaff) {
        if (state.users.some(user => user.email.toLowerCase() === staff.email)) continue;
        const now = new Date().toISOString();
        state.users.push({
          id: state.counters.user++, full_name: staff.full_name, email: staff.email,
          phone: staff.phone, password_hash: await bcrypt.hash(staff.password, 12),
          role: staff.role, address: staff.address, photo_url: null, is_active: true,
          is_verified: true, is_default_staff: true, created_at: now, updated_at: now
        });
        changed = true;
      }

      if (changed) await persist();
    })();
  }
  return initialization;
}

export async function readJsonStore(read) {
  await initializeJsonStore();
  await writes;
  return structuredClone(read(state));
}

export async function updateJsonStore(update) {
  await initializeJsonStore();
  const operation = writes.then(async () => {
    const result = update(state);
    await persist();
    return structuredClone(result);
  });
  writes = operation.catch(() => {});
  return operation;
}