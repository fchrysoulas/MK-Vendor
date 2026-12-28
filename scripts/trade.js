import { activeSources, gear, itemPack, itemSource, normalizeShop, offer, quote, resale, setQuantity, sourcePack, stock, validateShop } from "./model.js";
import { MODULE, canTrade, isNPC, money, preparePurchase, purse, stack, systemRules } from "./system.js";
import { serialize, serializeEdit } from "./writes.js";

export function shops(game) {
  return game.settings.get(MODULE, "shops");
}

export function saveShop(game, vendorId, draft, previous, origin) {
  return serializeEdit(game, origin, editor => save(game, editor, vendorId, draft, previous));
}

async function save(game, editor, vendorId, draft, previous) {
  const current = shops(game);
  if (editor.hasPermission?.("SETTINGS_MODIFY") === false) throw new Error("You cannot modify world settings.");
  if (!isNPC(game.actors.get(vendorId), systemRules(game))) throw new Error("Choose a world NPC as GM.");
  if (JSON.stringify(current[vendorId]) !== previous) throw new Error("Vendor settings, stock or funds changed. Refresh before editing.");
  validateShop(draft);
  if (draft.open) {
    for (const { pack } of activeSources(draft)) {
      if (!gearPack(game, pack, editor) || !gearPack(game, pack, game.user)) {
        throw new Error("Remove unavailable compendiums before opening the shop.");
      }
    }
  }
  const next = normalizeShop(draft);
  await game.settings.set(MODULE, "shops", { ...current, [vendorId]: next });
  if (JSON.stringify(shops(game)[vendorId]) !== JSON.stringify(next)) {
    throw new Error("Vendor save not confirmed. Refresh before editing.");
  }
}

function gearPack(game, id, user) {
  const pack = game.packs.get(id);
  return pack?.documentName === "Item" && pack.testUserPermission(user, "OBSERVER") ? pack : null;
}

// Never resolve an arbitrary UUID from the UI or open an editable document.
// Load the selected pack entry, then recheck access before showing details.
export async function inspectOffer(game, vendorId, actorId, row) {
  const id = itemPack(row.item);
  const pack = gearPack(game, id, game.user);
  const item = await pack?.getDocument(row.item.id);
  const registry = shops(game);
  const shop = registry[vendorId];
  const source = shop && activeSources(shop).find(entry => entry.pack === id);
  const rules = systemRules(game);
  if (!item || item.uuid !== row.item.uuid || gearPack(game, id, game.user) !== pack
    || !isNPC(game.actors.get(vendorId), rules) || !source || source.excluded.includes(item.id)
    || (!game.user.isGM && !shop.open)) throw new Error("This item is no longer available. Refresh the shop.");
  const current = offer(item, shop, rules, source);
  if (!row.owned) return current;
  const actor = game.actors.get(actorId);
  const owned = actor?.items.get(row.owned.id);
  if (!canTrade(actor, game.user, rules, registry) || owned !== row.owned) {
    throw new Error("Your inventory changed. Refresh the shop.");
  }
  const [sale] = resale([owned], [{ ...current, uniqueName: row.uniqueName }]);
  if (!sale) throw new Error("Your inventory changed. Refresh the shop.");
  return sale;
}

// Only automatic display refreshes may reuse the open window's documents.
// Never reuse a partial catalogue or assume that Observer access persists.
export function canReuseCatalogue(game, shop, loaded) {
  const sources = activeSources(shop);
  return loaded.size === sources.length && sources.every(({ pack }) =>
    loaded.has(pack) && gearPack(game, pack, game.user) === loaded.get(pack));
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

const UNCERTAIN = "Trade interrupted. Ask the GM to check both balances, inventory and stock before retrying.";
const CANCELLED = "Trade cancelled. Balances, inventory and stock are unchanged.";

// Cash belongs to the vendor, stock belongs to a single compendium entry.
// Both changes share one Setting write and a single rollback snapshot.
function shopUpdate(game, vendorId, row, total) {
  if (total.stockAfter === undefined && total.fundsAfter === undefined) return null;
  const registry = shops(game);
  const before = registry[vendorId];
  const after = structuredClone(normalizeShop(before));
  const source = activeSources(after).find(entry => entry.pack === itemPack(row.item));
  if (!source || source.quantities?.[row.item.id] !== row.inStock || before.funds !== row.vendorFunds) {
    throw new Error("Vendor stock or funds changed. Refresh the shop.");
  }
  if (total.stockAfter !== undefined) setQuantity(source, row.item.id, total.stockAfter);
  if (total.fundsAfter !== undefined) after.funds = total.fundsAfter;
  const value = { ...registry, [vendorId]: after };
  const matches = expected => JSON.stringify(shops(game)[vendorId]) === JSON.stringify(expected);
  return {
    applied: () => matches(after),
    unchanged: () => matches(before),
    operation() {
      const setting = game.settings.get(MODULE, "shops", { document: true });
      if (!setting?._id) throw new Error("Cannot update the vendor’s saved shop.");
      return { action: "update", documentName: "Setting", updates: [{ _id: setting._id, value: JSON.stringify(value) }] };
    },
    async reserve() {
      await game.settings.set(MODULE, "shops", value);
      if (!matches(after)) throw new Error("Could not save the vendor’s stock and funds.");
    },
    async restore() {
      if (matches(before)) return;
      if (!matches(after)) throw new Error(UNCERTAIN);
      await game.settings.set(MODULE, "shops", { ...shops(game), [vendorId]: before });
      if (!matches(before)) throw new Error(UNCERTAIN);
    },
  };
}

// Foundry 13 writes documents separately. Reserve the shop changes first,
// then restore the shop and purse if the inventory operation is vetoed.
async function commitSeparate(actor, op, wallet, rollback, state, shopChange) {
  let walletStarted = false;
  let itemStarted = false;
  try {
    if (shopChange) {
      await shopChange.reserve();
      if (!state.refunded() || !state.unchanged()) throw new Error("Trade changed during checkout.");
    }
    walletStarted = true;
    await actor.update(wallet);
    if (!state.paid() || !state.unchanged() || !state.shopUpdated()) throw new Error("Trade changed during checkout.");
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
    if (itemStarted && state.complete() && state.paid() && state.shopUpdated()) return;
    if (itemStarted && !state.unchanged()) throw new Error(UNCERTAIN, { cause: failure });
    try {
      try { if (walletStarted && state.paid()) await actor.update(rollback); }
      finally { if (shopChange) await shopChange.restore(); }
    } catch (error) { throw new Error(UNCERTAIN, { cause: error }); }
    if (!state.refunded() || !state.unchanged()) throw new Error(UNCERTAIN, { cause: failure });
    throw new Error(CANCELLED, { cause: failure });
  }
}

async function commit(actor, row, total, { randomID, modifyBatch }, shopChange) {
  const account = purse(actor, row.rules);
  const wallet = { [account.path]: account.encode(total.after) };
  const rollback = { [account.path]: account.before };
  const id = row.owned?.id ?? randomID();
  const expected = row.owned ? row.count - total.quantity : total.quantity;
  const op = itemOperation(actor, row, total.quantity, id);
  const count = () => actor.items.has(id) ? stack(actor.items.get(id), row.rules).count : undefined;
  const state = {
    shopUpdated: () => !shopChange || shopChange.applied(),
    paid: () => purse(actor, row.rules).balance === total.after,
    refunded: () => purse(actor, row.rules).balance === account.balance,
    unchanged: () => row.owned ? count() === row.count : !actor.items.has(id),
    complete: () => expected ? count() === expected : !actor.items.has(id),
  };
  if (!state.unchanged()) throw new Error("Inventory changed. Refresh the shop.");
  if (modifyBatch) {
    const operations = [{ action: "update", documentName: "Actor", updates: [{ _id: actor.id, ...wallet }] }, op];
    if (shopChange) operations.push(shopChange.operation());
    try { await modifyBatch(operations); }
    catch (error) {
      // The server error may include the serialized shops. Keep it in the GM log.
      const unchanged = state.refunded() && state.unchanged() && (!shopChange || shopChange.unchanged());
      throw new Error(unchanged ? CANCELLED : UNCERTAIN, { cause: error });
    }
  } else {
    await commitSeparate(actor, op, wallet, rollback, state, shopChange);
  }
  if (!state.paid() || !state.complete() || !state.shopUpdated()) throw new Error(UNCERTAIN);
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
  await commit(actor, row, total, runtime, shopUpdate(game, vendor.id, row, total));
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
