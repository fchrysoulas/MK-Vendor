import { activeSources, gear, itemPack, itemSource, normalizeShop, quote, resale, setQuantity, sourcePack, stock, validateShop } from "./model.js";
import { MODULE, canTrade, isNPC, money, preparePurchase, purse, stack, systemRules } from "./system.js";

export function shops(game) {
  return game.settings.get(MODULE, "shops");
}

// A settings save and a trade both write the shop registry. Serialize them on
// the GM client so a queued request always checks the latest committed stock.
const writes = new WeakMap();
function serialize(game, task) {
  const result = (writes.get(game) ?? Promise.resolve()).then(task);
  writes.set(game, result.catch(() => {}));
  return result;
}

export function saveShop(game, vendorId, draft, previous) {
  return serialize(game, () => save(game, vendorId, draft, previous));
}

async function save(game, vendorId, draft, previous) {
  const current = shops(game);
  if (!game.user.isGM || !isNPC(game.actors.get(vendorId), systemRules(game))) throw new Error("Choose a world NPC as GM.");
  if (JSON.stringify(current[vendorId]) !== previous) throw new Error("Vendor settings or stock changed. Refresh before editing.");
  validateShop(draft);
  if (draft.open) {
    for (const { pack } of activeSources(draft)) {
      if (!gearPack(game, pack, game.user)) throw new Error("Remove unavailable compendiums before opening the shop.");
    }
  }
  await game.settings.set(MODULE, "shops", { ...current, [vendorId]: normalizeShop(draft) });
}

function gearPack(game, id, user) {
  const pack = game.packs.get(id);
  return pack?.documentName === "Item" && pack.testUserPermission(user, "OBSERVER") ? pack : null;
}

// Each pack is optional at read time. A player can keep trading from the
// packs they can see even when another pack is private or unavailable.
export async function catalogue(game, shop, user, rules, onlyPack) {
  const sources = activeSources(shop);
  const results = await Promise.all(sources.map(async ({ pack: id }) => {
    if (onlyPack !== undefined && id !== onlyPack) return null;
    const pack = gearPack(game, id, user);
    if (!pack) return null;
    try {
      const items = (await pack.getDocuments()).filter(item => itemPack(item) === id);
      if (gearPack(game, id, user) !== pack) return null;
      return { id, pack, items };
    } catch (error) {
      if (game.user.isGM) console.warn("MK Vendor | Could not load compendium", id, error);
      return null;
    }
  }));
  const loaded = results.filter(Boolean);
  return {
    packs: new Map(loaded.map(entry => [entry.id, entry.pack])),
    items: gear(loaded.flatMap(entry => entry.items), rules),
    complete: loaded.length === sources.length,
  };
}

function purchase(item, quantity, id, rules) {
  const data = item.toObject();
  data._id = id;
  delete data.ownership;
  data._stats = { compendiumSource: item.uuid };
  data.folder = null;
  data.sort = 0;
  data.flags = { ...data.flags, [MODULE]: { source: item.uuid } };
  preparePurchase(data, quantity, stack(item, rules).path);
  return data;
}

function itemOperation(actor, row, quantity, newId) {
  const base = { documentName: "Item", parent: actor };
  if (!row.owned) {
    return { ...base, action: "create", data: [purchase(row.item, quantity, newId, row.rules)], keepId: true, renderSheet: false };
  }
  const remaining = row.count - quantity;
  if (!remaining) return { ...base, action: "delete", ids: [row.owned.id] };
  return { ...base, action: "update", updates: [{ _id: row.owned.id, ["system." + stack(row.owned, row.rules).path]: remaining }] };
}

const UNCERTAIN = "Trade interrupted. Ask the GM to check the balance, inventory and vendor stock before retrying.";

function stockUpdate(game, vendorId, row, total) {
  if (total.stockAfter === undefined) return null;
  const registry = shops(game);
  const before = registry[vendorId];
  const after = structuredClone(normalizeShop(before));
  const source = activeSources(after).find(entry => entry.pack === itemPack(row.item));
  if (source?.quantities?.[row.item.id] !== row.inStock) throw new Error("Vendor stock changed. Refresh the shop.");
  setQuantity(source, row.item.id, total.stockAfter);
  const value = { ...registry, [vendorId]: after };
  const matches = expected => JSON.stringify(shops(game)[vendorId]) === JSON.stringify(expected);
  return {
    applied: () => matches(after),
    operation() {
      const setting = game.settings.get(MODULE, "shops", { document: true });
      if (!setting?._id) throw new Error("Cannot update the vendor’s saved stock.");
      return { action: "update", documentName: "Setting", updates: [{ _id: setting._id, value: JSON.stringify(value) }] };
    },
    async reserve() {
      await game.settings.set(MODULE, "shops", value);
      if (!matches(after)) throw new Error("Could not save vendor stock.");
    },
    async restore() {
      if (matches(before)) return;
      if (!matches(after)) throw new Error(UNCERTAIN);
      await game.settings.set(MODULE, "shops", { ...shops(game), [vendorId]: before });
      if (!matches(before)) throw new Error(UNCERTAIN);
    },
  };
}

// Foundry 13 writes documents separately. Reserve stock before transferring
// funds, and restore both if the inventory operation is vetoed.
async function commitSeparate(actor, op, wallet, rollback, state, supply) {
  let walletStarted = false;
  let itemStarted = false;
  try {
    if (supply) {
      await supply.reserve();
      if (!state.refunded() || !state.unchanged()) throw new Error("Trade changed during checkout.");
    }
    walletStarted = true;
    await actor.update(wallet);
    if (!state.paid() || !state.unchanged() || !state.stocked()) throw new Error("Trade changed during checkout.");
    itemStarted = true;
    if (op.action === "create") {
      await actor.createEmbeddedDocuments("Item", op.data, { keepId: true, renderSheet: false });
    } else if (op.action === "delete") {
      await actor.deleteEmbeddedDocuments("Item", op.ids);
    } else {
      await actor.updateEmbeddedDocuments("Item", op.updates);
    }
    if (!state.complete()) throw new Error("Inventory update cancelled.");
  } catch (failure) {
    if (itemStarted && state.complete() && state.paid() && state.stocked()) return;
    if (itemStarted && !state.unchanged()) throw new Error(UNCERTAIN, { cause: failure });
    try {
      try { if (walletStarted && state.paid()) await actor.update(rollback); }
      finally { if (supply) await supply.restore(); }
    } catch (error) { throw new Error(UNCERTAIN, { cause: error }); }
    if (!state.refunded() || !state.unchanged()) throw new Error(UNCERTAIN, { cause: failure });
    throw new Error("Trade cancelled. Balance, inventory and stock are unchanged.", { cause: failure });
  }
}

async function commit(actor, row, total, { randomID, modifyBatch }, supply) {
  const account = purse(actor, row.rules);
  const wallet = { [account.path]: account.encode(total.after) };
  const rollback = { [account.path]: account.before };
  const id = row.owned?.id ?? randomID();
  const expected = row.owned ? row.count - total.quantity : total.quantity;
  const op = itemOperation(actor, row, total.quantity, id);
  const count = () => actor.items.has(id) ? stack(actor.items.get(id), row.rules).count : undefined;
  const state = {
    stocked: () => !supply || supply.applied(),
    paid: () => purse(actor, row.rules).balance === total.after,
    refunded: () => purse(actor, row.rules).balance === account.balance,
    unchanged: () => row.owned ? count() === row.count : !actor.items.has(id),
    complete: () => expected ? count() === expected : !actor.items.has(id),
  };
  if (!state.unchanged()) throw new Error("Inventory changed. Refresh the shop.");
  if (modifyBatch) {
    const operations = [{ action: "update", documentName: "Actor", updates: [{ _id: actor.id, ...wallet }] }, op];
    if (supply) operations.push(supply.operation());
    await modifyBatch(operations);
  } else {
    await commitSeparate(actor, op, wallet, rollback, state, supply);
  }
  if (!state.paid() || !state.complete() || !state.stocked()) throw new Error(UNCERTAIN);
}

function participants(game, userId, request) {
  const user = game.users.get(userId);
  const vendor = game.actors.get(request.vendorId);
  const actor = game.actors.get(request.actorId);
  const rules = systemRules(game);
  const registry = shops(game);
  const shop = registry[request.vendorId];
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id || !user?.active
      || !isNPC(vendor, rules) || !shop?.open || !canTrade(actor, user, rules, registry)) {
    throw new Error("Choose an open shop and a character you own.");
  }
  return { user, actor, vendor, shop, rules };
}

// Only the elected GM calls this. Rebuild the offer from live documents inside the
// queue. The player's quote is a stale-price check, never the source of a payout.
export function checkout(game, userId, request, runtime, deadline) {
  return serialize(game, () => processTrade(game, userId, request, runtime, deadline));
}

async function processTrade(game, userId, request, runtime, deadline) {
  const selected = participants(game, userId, request);
  const buying = request.side === "buy";
  // Only legacy resales without a source need a full cross-pack name check.
  const source = buying ? request.source : itemSource(selected.actor.items.get(request.itemId));
  const target = sourcePack(source);
  const ids = activeSources(selected.shop).map(s => s.pack);
  if ((buying || source) && !ids.includes(target)) throw new Error("This compendium is no longer available.");
  const data = await catalogue(game, selected.shop, selected.user, selected.rules, target);
  const { user, actor, vendor, shop, rules } = participants(game, userId, request);
  if (JSON.stringify(ids) !== JSON.stringify(activeSources(shop).map(s => s.pack))
      || [...data.packs].some(([id, pack]) => gearPack(game, id, user) !== pack) || Date.now() > deadline) {
    throw new Error("Shop changed or request expired. Refresh the shop.");
  }
  const offers = stock(data.items, shop, rules, data.complete);
  const row = buying ? offers.find(entry => entry.item.uuid === request.source)
    : resale(actor.items.contents, offers).find(entry => entry.owned.id === request.itemId);
  if (!row || row.item.uuid !== request.source || row.count !== request.ownedQuantity) {
    throw new Error("Stock or inventory changed. Refresh the shop.");
  }
  const account = purse(actor, rules);
  if (request.account !== account.path || request.unit !== account.unit) {
    throw new Error("Currency settings changed. Refresh the shop.");
  }
  const total = quote(row, request.side, request.lots, account.balance, account.unit);
  if (request.amount !== total.amount || request.quantity !== total.quantity) {
    throw new Error("The price or lot size changed. Review the new price.");
  }
  await commit(actor, row, total, runtime, stockUpdate(game, vendor.id, row, total));
  return `${actor.name} ${buying ? "bought" : "sold"} ${total.quantity} × ${row.item.name} ${buying ? "from" : "to"} ${vendor.name} for ${money(total.amount, account.unit)}.`;
}

export function tradeRequest(vendorId, actor, row, side, lots) {
  const account = purse(actor, row.rules);
  const { amount, quantity } = quote(row, side, lots, account.balance, account.unit);
  const request = { vendorId, actorId: actor.id, source: row.item.uuid, side, lots, amount, quantity,
    account: account.path, unit: account.unit };
  if (row.owned) Object.assign(request, { itemId: row.owned.id, ownedQuantity: row.count });
  return request;
}
