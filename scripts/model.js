import { MODULE, isGear, itemPrice, money, preferredPack, stack } from "./system.js";

export const MAX_LOTS = 999;

export function defaultShop(packs, system) {
  return { open: false, pack: preferredPack(packs, system), margin: 0, buyback: 50, excluded: [], prices: {} };
}

export function validateShop(shop) {
  if (!Number.isSafeInteger(shop.margin) || shop.margin < -99 || shop.margin > 10000) {
    throw new Error("Enter a whole price adjustment between −99% and +10,000%.");
  }
  if (!Number.isSafeInteger(shop.buyback) || shop.buyback < 0 || shop.buyback > 100) {
    throw new Error("Enter a whole buyback rate between 0% and 100%.");
  }
  if (!Object.values(shop.prices).every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("Enter positive whole prices or clear the fields to use compendium prices.");
  }
  for (const value of Object.values(shop.prices)) percent(percent(value, 100 + shop.margin), shop.buyback);
  if (typeof shop.open !== "boolean" || !Array.isArray(shop.excluded) || !shop.pack) {
    throw new Error("Check this vendor’s settings.");
  }
}

// Prices are for one complete lot. Round once per lot, then multiply by the number traded.
function percent(amount, rate) {
  const product = amount * rate;
  if (!Number.isSafeInteger(product)) throw new Error("This price is too large.");
  return rate ? Math.max(1, Math.round(product / 100)) : 0;
}

export function gear(documents, rules = {}) {
  return documents.filter(item => isGear(item, rules))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function offer(item, shop, rules = {}) {
  const base = shop.prices[item.id] ?? itemPrice(item, rules);
  const lot = item.flags?.["item-piles"]?.system?.quantityForPrice ?? 1;
  const { count, path } = stack(item, rules);
  const stackable = !!path;
  const buy = count !== null && (stackable || lot === 1) && base > 0 && Number.isSafeInteger(lot) && lot > 0 ? percent(base, 100 + shop.margin) : null;
  return { item, lot, rules, stackable, buy, sell: buy === null ? null : percent(buy, shop.buyback) };
}

export function stock(items, shop, rules = {}) {
  validateShop(shop);
  const excluded = new Set(shop.excluded);
  const keys = new Map();
  for (const item of items) {
    const key = item.type + "/" + item.name;
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  return items.filter(item => !excluded.has(item.id)).map(item => ({
    ...offer(item, shop, rules), uniqueName: keys.get(item.type + "/" + item.name) === 1,
  }));
}

function matchingOffer(item, offers) {
  const source = item.flags?.[MODULE]?.source ?? item._stats?.compendiumSource ?? item.flags?.core?.sourceId;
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
  if (after < 0) throw new Error(`You need ${money(-after, unit)} more.`);
  return { amount, quantity, after };
}
