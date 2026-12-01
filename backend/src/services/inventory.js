import { ApiError } from "../utils/api.js";

const normalizeInventoryKey = value =>
  String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function inventoryItemMatches(item, kind) {
  const key = normalizeInventoryKey(`${item.item_code || ""} ${item.item_name || item.name || ""}`);
  if (kind === "caps") return key.includes("cap");
  if (kind === "seals") return key.includes("seal");
  if (kind === "covers") return key.includes("cover");
  if (kind === "slim") return key.includes("slim");
  if (kind === "round") return key.includes("round");
  if (kind === "mini") return key.includes("mini");
  if (kind === "refillBottle") {
    return key.includes("refill bottle") || (key.includes("bottle") && !key.includes("cap"));
  }
  return false;
}

function containerInventoryKind(containerType) {
  const key = normalizeInventoryKey(containerType);
  if (key.includes("mini")) return "mini";
  if (key.includes("round")) return "round";
  if (key.includes("slim")) return "slim";
  if (key.includes("bottle")) return "refillBottle";
  return null;
}

export function buildOrderInventoryDeductionPlan(inventory, order, containerType) {
  const quantity = Number(order.quantity);
  const consumables = [
    ["caps", "Bottle caps"],
    ["seals", "Safety seals"],
    ["covers", "Gallon covers"]
  ].map(([kind, label]) => {
    const item = inventory.find(entry => inventoryItemMatches(entry, kind));
    if (!item) throw new ApiError(409, `${label} inventory is not configured.`);
    return item;
  });

  const option = normalizeInventoryKey(order.container_option || order.containerOption || order.gallonOption || "");
  const requiresContainerStock = !order.container_stock_deducted && !order.containerStockDeducted && (
    option.includes("borrow") ||
    option.includes("buy new") ||
    option.includes("new container") ||
    option.includes("purchase")
  );
  let containerItem = null;
  if (requiresContainerStock) {
    const kind = containerInventoryKind(containerType);
    containerItem = kind ? inventory.find(entry => inventoryItemMatches(entry, kind)) : null;
    if (!containerItem) {
      throw new ApiError(409, `Container inventory for ${containerType || "this product"} is not configured.`);
    }
  }

  return {
    quantity,
    consumables,
    containerItem,
    items: [...new Map([...consumables, ...(containerItem ? [containerItem] : [])].map(item => [item.id, item])).values()]
  };
}

export function buildBorrowedContainerDeductionPlan(inventory, quantity, containerType) {
  const kind = containerInventoryKind(containerType);
  const containerItem = kind
    ? inventory.find(item => inventoryItemMatches(item, kind))
    : null;
  if (!containerItem) {
    throw new ApiError(409, `Container inventory for ${containerType || "this product"} is not configured.`);
  }
  if (Number(containerItem.quantity) < quantity) {
    throw new ApiError(409, `Insufficient ${containerItem.item_name} inventory.`);
  }
  return { quantity, containerItem, consumables: [], items: [containerItem] };
}

export function deductJsonInventory(plan) {
  const updatedAt = new Date().toISOString();
  for (const item of plan.items) {
    item.quantity = Math.max(0, Number(item.quantity) - plan.quantity);
    item.updated_at = updatedAt;
  }
}

export async function deductDatabaseInventory(client, plan) {
  for (const item of plan.items) {
    const { rowCount } = await client.query(
      "UPDATE inventory SET quantity = GREATEST(0, quantity - $1), updated_at = NOW() WHERE id = $2",
      [plan.quantity, item.id]
    );
    if (!rowCount) throw new ApiError(409, `${item.item_name || item.item_code} inventory is not configured.`);
  }
  const { rows } = await client.query("SELECT * FROM inventory ORDER BY item_name");
  return rows;
}
