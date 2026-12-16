import { activeSources, gear, itemPack, itemSource, normalizeShop, quote, resale, sourcePack, stock, validateShop } from "./model.js";
import { MODULE, canTrade, isNPC, money, preparePurchase, purse, stack, systemRules } from "./system.js";

export function shops(game) {
  return game.settings.get(MODULE, "shops");
}

export async function saveShop(game, vendorId, draft, previous) {
  const current = shops(game);
  if (!game.user.isGM || !isNPC(game.actors.get(vendorId), systemRules(game))) throw new Error("Choose a world NPC as GM.");
  if (JSON.stringify(current[vendorId]) !== previous) throw new Error("Vendor settings changed. Reopen this shop.");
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

const UNCERTAIN = "Trade interrupted. Ask the GM to check the balance and inventory before retrying.";

// Foundry 13 has separate document writes. Reserve the coins, then restore the exact
// denominations if an inventory operation is vetoed. A hook can throw after a successful write.
async function commitSeparate(actor, op, wallet, rollback, state) {
  try {
    await actor.update(wallet);
    if (!state.paid() || !state.unchanged()) throw new Error("Trade changed during checkout.");
    if (op.action === "create") {
      await actor.createEmbeddedDocuments("Item", op.data, { keepId: true, renderSheet: false });
    } else if (op.action === "delete") {
      await actor.deleteEmbeddedDocuments("Item", op.ids);
    } else {
      await actor.updateEmbeddedDocuments("Item", op.updates);
    }
    if (!state.complete()) throw new Error("Inventory update cancelled.");
  } catch (failure) {
    if (state.complete() && state.paid()) return;
    if (!state.unchanged()) throw new Error(UNCERTAIN, { cause: failure });
    if (state.paid()) {
      try { await actor.update(rollback); }
      catch (error) { throw new Error(UNCERTAIN, { cause: error }); }
    }
    if (!state.refunded()) throw new Error(UNCERTAIN, { cause: failure });
    throw new Error("Trade cancelled. Balance and inventory are unchanged.", { cause: failure });
  }
}

async function commit(actor, row, total, { randomID, modifyBatch }) {
  const account = purse(actor, row.rules);
  const wallet = { [account.path]: account.encode(total.after) };
  const rollback = { [account.path]: account.before };
  const id = row.owned?.id ?? randomID();
  const expected = row.owned ? row.count - total.quantity : total.quantity;
  const op = itemOperation(actor, row, total.quantity, id);
  const count = () => actor.items.has(id) ? stack(actor.items.get(id), row.rules).count : undefined;
  const state = {
    paid: () => purse(actor, row.rules).balance === total.after,
    refunded: () => purse(actor, row.rules).balance === account.balance,
    unchanged: () => row.owned ? count() === row.count : !actor.items.has(id),
    complete: () => expected ? count() === expected : !actor.items.has(id),
  };
  if (!state.unchanged()) throw new Error("Inventory changed. Refresh the shop.");
  if (modifyBatch) {
    await modifyBatch([{ action: "update", documentName: "Actor", updates: [{ _id: actor.id, ...wallet }] }, op]);
  } else {
    await commitSeparate(actor, op, wallet, rollback, state);
  }
  if (!state.paid() || !state.complete()) throw new Error(UNCERTAIN);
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
export async function checkout(game, userId, request, runtime, deadline) {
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
  await commit(actor, row, total, runtime);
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
