import { MODULE, isGear, itemPrice, money, preferredPack, stack } from "./system.js";

export const MAX_LOTS = 999;

export function defaultShop(packs, system) {
  return normalizeShop({ open: false, pack: preferredPack(packs, system), margin: 0, buyback: 50 });
}

// Version 1.0 stored a single pack on the vendor. Convert in memory and only
// persist the new shape when the GM saves that vendor.
export function normalizeShop(shop) {
  if (shop.sources !== undefined) return shop;
  const { pack, excluded = [], prices = {}, ...rest } = shop;
  return { ...rest, sources: pack ? [{ pack, excluded, prices }] : [] };
}

export function activeSources(shop) {
  return normalizeShop(shop).sources.filter(source => !source.disabled);
}

export function setSource(shop, pack, enabled) {
  const source = shop.sources.find(entry => entry.pack === pack);
  if (enabled) {
    if (source) delete source.disabled;
    else shop.sources.push({ pack, excluded: [], prices: {} });
  } else if (source) {
    if (source.excluded.length || Object.keys(source.prices).length || Object.keys(source.quantities ?? {}).length) source.disabled = true;
    else shop.sources.splice(shop.sources.indexOf(source), 1);
  }
}

export function sourcePack(uuid) {
  return typeof uuid === "string" ? uuid.match(/^Compendium\.(.+)\.Item\.[^.]+$/u)?.[1] : undefined;
}

export function itemPack(item) {
  return item.pack ?? sourcePack(item.uuid);
}

// Missing entries mean unlimited. Zero is a saved count, including after a
// purchase empties the shelf. Counts are individual items, independent of lots.
export function setQuantity(source, id, count) {
  if (count === undefined) {
    if (source.quantities) {
      delete source.quantities[id];
      if (!Object.keys(source.quantities).length) delete source.quantities;
    }
  } else {
    source.quantities ??= {};
    source.quantities[id] = count;
  }
}

export function setIncluded(shop, items, included) {
  const grouped = new Map(activeSources(shop).map(source => [source.pack, new Set(source.excluded)]));
  for (const item of items) {
    const ids = grouped.get(itemPack(item));
    if (included) ids.delete(item.id);
    else ids.add(item.id);
  }
  for (const source of activeSources(shop)) source.excluded = [...grouped.get(source.pack)];
}

// Omitted fields keep their values. An explicit null restores the default;
// zero is a stock count, not a request for unlimited stock.
export function bulkEdit(draft, items, changes) {
  const next = structuredClone(normalizeShop(draft));
  const sources = new Map(activeSources(next).map(source => [source.pack, source]));
  for (const item of items) {
    const source = sources.get(itemPack(item));
    if (!source) throw new Error("The compendium changed. Check the items shown.");
    if (changes.stock === null) delete source.quantities?.[item.id];
    else if (changes.stock !== undefined) setQuantity(source, item.id, changes.stock);
    if (changes.price === null) delete source.prices[item.id];
    else if (changes.price !== undefined) source.prices[item.id] = changes.price;
  }
  // Check for empty maps once per pack rather than once per cleared item.
  if (changes.stock === null) {
    for (const source of sources.values()) {
      if (source.quantities && !Object.keys(source.quantities).length) delete source.quantities;
    }
  }
  if (typeof changes.included === "boolean") setIncluded(next, items, changes.included);
  validateShop(next);
  return next;
}

export function validateShop(shop) {
  if (!Number.isSafeInteger(shop.margin) || shop.margin < -99 || shop.margin > 10000) {
    throw new Error("Enter a whole price adjustment between −99% and +10,000%.");
  }
  if (!Number.isSafeInteger(shop.buyback) || shop.buyback < 0 || shop.buyback > 100) {
    throw new Error("Enter a whole buyback rate between 0% and 100%.");
  }
  if (shop.funds !== undefined && (!Number.isSafeInteger(shop.funds) || shop.funds < 0)) {
    throw new Error("Vendor funds must be a nonnegative whole amount. Leave blank for unlimited funds.");
  }
  const { sources } = normalizeShop(shop);
  if (typeof shop.open !== "boolean" || !Array.isArray(sources)) throw new Error("Check this vendor’s settings.");
  const seen = new Set();
  for (const source of sources) {
    if (!source || typeof source.pack !== "string" || !source.pack || seen.has(source.pack)
      || !Array.isArray(source.excluded) || !source.prices || typeof source.prices !== "object"
      || Array.isArray(source.prices)) throw new Error("Check this vendor’s compendiums.");
    seen.add(source.pack);
    if (source.quantities !== undefined && (!source.quantities || typeof source.quantities !== "object"
      || Array.isArray(source.quantities)
      || !Object.values(source.quantities).every(value => Number.isSafeInteger(value) && value >= 0))) {
      throw new Error("Stock must be a whole number of units, zero or more. Leave it blank for unlimited stock.");
    }
    if (!Object.values(source.prices).every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new Error("Enter positive whole prices or clear the fields to use compendium prices.");
    }
    if (!source.disabled) {
      for (const value of Object.values(source.prices)) {
        if (percent(percent(value, 100 + shop.margin), shop.buyback) === null) throw new Error("This price is too large.");
      }
    }
  }
  if (shop.open && !activeSources(shop).length) {
    throw new Error("Add at least one Item compendium before opening this vendor.");
  }
}

// Prices are for one complete lot. Round once per lot, then multiply by the number traded.
function percent(amount, rate) {
  const product = amount * rate;
  if (amount === null || !Number.isSafeInteger(product)) return null;
  return rate ? Math.max(1, Math.round(product / 100)) : 0;
}

export function lotSize(item) {
  const lot = item.flags?.["item-piles"]?.system?.quantityForPrice ?? 1;
  return Number.isSafeInteger(lot) && lot > 0 ? lot : null;
}

export function gear(documents, rules = {}) {
  return documents.filter(item => isGear(item, rules))
    .sort((a, b) => a.name.localeCompare(b.name) || a.uuid.localeCompare(b.uuid));
}

export function offer(item, shop, rules = {}, source = activeSources(shop).find(s => s.pack === itemPack(item))) {
  const base = source?.prices[item.id] ?? itemPrice(item, rules);
  const lot = lotSize(item);
  const { count, path } = stack(item, rules);
  const stackable = !!path;
  // An unusable compendium price must not prevent trading other entries.
  const buy = count !== null && (stackable || lot === 1) && base > 0 && lot !== null ? percent(base, 100 + shop.margin) : null;
  const inStock = source?.quantities?.[item.id];
  return { item, lot, rules, stackable, inStock, vendorFunds: shop.funds,
    buy, sell: buy === null ? null : percent(buy, shop.buyback) };
}

export function stock(items, shop, rules = {}, complete = true) {
  validateShop(shop);
  const sources = new Map(activeSources(shop).map(s => [s.pack, { ...s, excluded: new Set(s.excluded) }]));
  const keys = new Map();
  const rows = [];
  for (const item of items) {
    const source = sources.get(itemPack(item));
    if (!source) continue;
    const key = item.type + "/" + item.name;
    keys.set(key, (keys.get(key) ?? 0) + 1);
    if (!source.excluded.has(item.id)) rows.push(offer(item, shop, rules, source));
  }
  // An unlinked legacy item must have exactly one possible origin, even
  // when a namesake has been excluded or one of the packs cannot be read.
  for (const row of rows) row.uniqueName = complete && keys.get(row.item.type + "/" + row.item.name) === 1;
  return rows;
}

export function itemSource(item) {
  return item?.flags?.[MODULE]?.source ?? item?._stats?.compendiumSource ?? item?.flags?.core?.sourceId;
}

function matchingOffer(item, offers) {
  const source = itemSource(item);
  if (source) return offers.find(row => row.item.uuid === source && row.item.type === item.type);
  // Older hand-created gear may have no source. Never guess between namesakes.
  return offers.find(row => row.uniqueName && row.item.type === item.type && row.item.name === item.name);
}

export function resale(items, offers) {
  const rows = [];
  for (const owned of items) {
    const data = owned.system ?? {};
    if (data.equipped === true || data.stashed === true || data.lost === true || data.broken === true || data.light?.active
      || data.identification?.identified === false || data.identified === false) continue;
    const row = matchingOffer(owned, offers);
    if (!row?.sell) continue;
    const { count, path } = stack(owned, row.rules);
    if (count === null || count < row.lot) continue;
    rows.push({ ...row, owned, count, stackable: !!path, available: Math.floor(count / row.lot) });
  }
  return rows.sort((a, b) => a.owned.name.localeCompare(b.owned.name));
}

export function quote(row, side, lots, balance, unit) {
  if (!["buy", "sell"].includes(side) || !row?.[side]) throw new Error("This trade is unavailable.");
  if (!Number.isSafeInteger(lots) || lots < 1 || lots > MAX_LOTS) {
    throw new Error(`Choose between 1 and ${MAX_LOTS} lots.`);
  }
  if (!row.stackable && lots > 1) throw new Error("Trade one non-stacking item at a time.");
  if (side === "sell" && !(lots <= row.available)) throw new Error("Check how many lots you have.");
  const amount = row[side] * lots;
  const quantity = row.lot * lots;
  const after = balance + (side === "buy" ? -amount : amount);
  if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(after) || !Number.isSafeInteger(quantity)
    || !Number.isSafeInteger(amount)) throw new Error("Check the price and the character’s balance.");
  const total = { amount, quantity, after };
  if (row.inStock !== undefined) {
    total.stockAfter = row.inStock + (side === "buy" ? -quantity : quantity);
    if (!Number.isSafeInteger(total.stockAfter)) throw new Error("Check the vendor’s stock quantity.");
    if (total.stockAfter < 0) {
      if (!row.inStock) throw new Error("Sold out.");
      throw new Error(`Only ${row.inStock} in stock. Choose fewer items.`);
    }
  }
  if (after < 0) throw new Error(`You need ${money(-after, unit)} more.`);
  // Use the rounded lot total actually exchanged. Omitted funds are
  // unlimited, while a balance of zero can be replenished by purchases.
  if (row.vendorFunds !== undefined) {
    total.fundsAfter = row.vendorFunds + (side === "buy" ? amount : -amount);
    if (!Number.isSafeInteger(total.fundsAfter)) throw new Error("Check the vendor’s funds.");
    if (total.fundsAfter < 0) throw new Error("This vendor can’t afford this sale.");
  }
  return total;
}
