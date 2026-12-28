import { serializeEdit } from "./writes.js";

// The GM's settings and the native document determine the write paths.
// A client's quoted account is only compared with the current one.
export const MODULE = "mk-vendor";
const DENOMINATIONS = { pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1 };
const SETTINGS = {
  wallet: ["Character balance", "Leave blank for automatic detection, enter a numeric path such as system.cash.value, or enter vendor for a separate purse."],
  unit: ["Currency label", "Optional label for single-currency balances, such as credits or silver."],
  price: ["Item price", "Leave blank for automatic detection or enter a numeric path such as system.value."],
  quantity: ["Item quantity", "Leave blank for automatic detection, enter a numeric path such as system.stack.size, or enter single for individual items."],
};

export function registerSettings(game, refresh) {
  for (const [key, [name, hint]] of Object.entries(SETTINGS)) {
    game.settings.register(MODULE, key, {
      name, hint, type: String, scope: "world", config: true, restricted: true, default: "", onChange: refresh,
    });
  }
}

export function systemRules(game) {
  const values = Object.fromEntries(Object.keys(SETTINGS).map(key => [key, game.settings.get(MODULE, key)?.trim() ?? ""]));
  const declared = game.documentTypes?.Actor;
  const types = declared?.length ? declared : [...new Set(game.actors.contents.map(actor => actor.type))];
  return { ...values, system: game.system?.id, types };
}

export function vendorTypes(rules) {
  if (rules.system === "shadowdark" && rules.types.includes("NPC")) return ["NPC"];
  const preferred = ["npc", "merchant", "creature", "monster", "enemy"];
  const rank = type => preferred.includes(type.toLowerCase()) ? preferred.indexOf(type.toLowerCase()) : preferred.length;
  return [...rules.types].sort((a, b) => rank(a) - rank(b));
}

export function isNPC(actor, rules) {
  return !!actor && !actor.pack && !actor.isToken && vendorTypes(rules).includes(actor.type);
}

export function canTrade(actor, user, rules, shops) {
  if (!actor || actor.pack || actor.isToken || shops[actor.id]?.open) return false;
  if (rules.system === "shadowdark" && (actor.type !== "Player" || actor.flags?.["mk-shadowdark"]?.isGroup)) return false;
  if (rules.types.length > 1 && actor.type.toLowerCase() === "npc") return false;
  return user.isGM || actor.testUserPermission(user, "OWNER");
}

export function isGear(item, rules) {
  if (item.invalid) return false;
  if (rules.system === "shadowdark") return ["Armor", "Basic", "Gem", "Potion", "Scroll", "Wand", "Weapon"].includes(item.type);
  return true;
}

export function preferredPack(packs, system) {
  const rank = id => {
    const suffix = id.split(".").at(-1).toLowerCase();
    const category = ["gear", "equipment", "items"].indexOf(suffix);
    const owner = id.split(".")[0];
    return (category < 0 ? 3 : category) * 3 + (owner === system ? 2 : owner === "world" ? 1 : 0);
  };
  return [...packs.entries()].filter(([, pack]) => pack.documentName === "Item" && pack.visible !== false)
    .map(([id]) => id).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0] ?? "";
}

function pathFor(value) {
  const path = value.replace(/^system\./u, "");
  if (!path.split(".").every(key => /^[A-Za-z][A-Za-z0-9_-]*$/u.test(key)
    && !["constructor", "prototype"].includes(key))) throw new Error("Check the field paths in MK Vendor settings.");
  return path;
}

function read(data, path) {
  return path.split(".").reduce((object, key) => object?.[key], data);
}

const valid = amount => Number.isSafeInteger(amount) && amount >= 0;
const keys = obj => Object.keys(DENOMINATIONS).filter(key => Object.hasOwn(obj, key));

export function copper(coins) {
  if (!coins || typeof coins !== "object" || !keys(coins).length) return null;
  let amount = 0;
  for (const key of keys(coins)) {
    const value = coins[key] ?? 0;
    if (!valid(value)) return null;
    amount += value * DENOMINATIONS[key];
  }
  return valid(amount) ? amount : null;
}

export function change(amount, denominations = ["gp", "sp", "cp"]) {
  if (!valid(amount)) throw new Error("Check the character’s balance.");
  const parts = {};
  for (const unit of denominations) {
    parts[unit] = Math.floor(amount / DENOMINATIONS[unit]);
    amount %= DENOMINATIONS[unit];
  }
  if (amount) throw new Error("This purse cannot make exact change.");
  return parts;
}

export function money(amount, unit = "cp") {
  if (amount === null) return "Ask GM";
  if (unit !== "cp") return `${amount} ${unit}`;
  return Object.entries(change(amount)).filter(([, value]) => value)
    .map(([key, value]) => `${value} ${key}`).join(" ") || "0 cp";
}

// Coin shops accept the same notation the shop displays. A bare integer
// always uses the same base unit as the vendor's price fields.
export function parseVendorFunds(value, unit) {
  const text = value.trim().toLowerCase();
  if (!text) return undefined;
  if (/^\d+$/u.test(text) && valid(Number(text))) return Number(text);
  if (unit === "cp") {
    let remaining = text;
    let amount = 0;
    while (remaining) {
      const match = /^(\d+)\s*(pp|gp|ep|sp|cp)\s*/u.exec(remaining);
      if (!match) break;
      amount += Number(match[1]) * DENOMINATIONS[match[2]];
      remaining = remaining.slice(match[0].length);
    }
    if (!remaining && valid(amount)) return amount;
    throw new Error("Enter whole copper pieces or coins such as 12 gp 5 sp. Leave blank for unlimited funds.");
  }
  throw new Error("Enter a nonnegative whole amount or leave vendor funds blank for unlimited funds.");
}

// Read stored data instead of computed totals. A mapped field that is missing
// or malformed blocks checkout rather than switching the character's account.
export function purse(actor, rules = {}) {
  const data = actor?._source?.system ?? actor?.system;
  const custom = rules.wallet && rules.wallet !== "vendor";
  const candidates = custom ? [pathFor(rules.wallet)] : ["coins", "currency", "credits", "money", "cash", "gold"];
  const label = rules.unit || (!actor && !rules.wallet && ["shadowdark", "dnd5e"].includes(rules.system) ? "cp" : "credits");
  if (actor && rules.wallet !== "vendor") {
    for (let path of candidates) {
      let raw = read(data, path);
      if (raw && typeof raw === "object" && (Object.hasOwn(raw, "cp")
        || (path === "currency" && rules.system === "dnd5e") || (path === "coins" && rules.system === "shadowdark"))) {
        const fields = Object.hasOwn(raw, "cp") ? keys(raw) : keys({ gp: 0, sp: 0, cp: 0, ...raw });
        const stored = Object.fromEntries(fields.map(key => [key, raw[key] ?? 0]));
        return { path: "system." + path, unit: "cp", balance: copper(stored), before: stored, encode: amount => change(amount, fields) };
      }
      if (!custom && raw && typeof raw === "object" && typeof raw.value === "number") {
        path += ".value";
        raw = raw.value;
      }
      if (custom || typeof raw === "number") {
        const unit = rules.unit || path.replace(/\.value$/u, "").split(".").at(-1);
        return { path: "system." + path, balance: valid(raw) ? raw : null, unit,
          before: raw, encode: amount => amount };
      }
    }
  }
  const balance = actor?.flags?.[MODULE]?.balance ?? 0;
  return { path: `flags.${MODULE}.balance`, separate: true, unit: label, balance: actor && valid(balance) ? balance : null,
    before: balance, encode: amount => amount };
}

export async function setPurse(game, actor, amount, previous, origin) {
  if (!game.user.isGM) throw new Error("Only a GM can change a vendor purse.");
  if (!origin && previous === undefined) previous = purse(actor, systemRules(game)).balance;
  return serializeEdit(game, origin, async editor => {
    const rules = systemRules(game);
    const account = purse(actor, rules);
    if (!actor || game.actors.get(actor.id) !== actor || !canTrade(actor, editor, rules, game.settings.get(MODULE, "shops"))
      || actor.canUserModify?.(editor, "update") === false || !account.separate || !valid(amount)) {
      throw new Error("Choose a character with a vendor purse and a whole balance.");
    }
    if (account.balance !== previous) throw new Error("The character’s purse changed. Refresh before editing.");
    await actor.update({ [account.path]: amount });
    if (purse(actor, rules).balance !== amount) throw new Error("Purse update not confirmed. Refresh before editing.");
  });
}

// Read only public presentation fields. Never enumerate arbitrary system
// data, which can include GM notes or the identity of unidentified gear.
export function itemInfo(item, rules = {}) {
  const data = item.system ?? {};
  if (data.identification?.identified === false || data.identified === false || data.identification?.status === "unidentified") {
    return { description: "This item is unidentified.", facts: [] };
  }
  const description = data.description?.value ?? data.description;
  const facts = [];
  const add = (label, value) => {
    if (Number.isFinite(value) || (typeof value === "string" && value.trim())) facts.push([label, value]);
  };
  if (rules.system === "shadowdark") {
    add("Details", data.subtext);
    add("Gear slots", data.slots?.slots_used);
    add("Per slot", data.slots?.per_slot);
  } else {
    add("Damage", data.damage?.value ?? data.damage);
    add("Armor", data.armor?.value ?? data.armor);
    add("Range", data.range?.value ?? data.range);
    add("Weight", data.weight?.value ?? data.weight);
    add("Rarity", data.rarity);
  }
  return { description: typeof description === "string" ? description : "", facts };
}

export function itemPrice(item, rules = {}) {
  const data = item.system;
  const raw = rules.price ? read(data, pathFor(rules.price)) : data?.price ?? data?.cost;
  if (valid(raw)) return raw;
  if (!raw || typeof raw !== "object") return null;
  if (raw.denomination) {
    if (!Object.hasOwn(DENOMINATIONS, raw.denomination) || !Number.isFinite(raw.value)) return null;
    const value = Math.round(raw.value * DENOMINATIONS[raw.denomination]);
    return valid(value) ? value : null;
  }
  if (valid(raw.value)) return raw.value;
  return copper(raw.value ?? raw);
}

export function stack(item, rules = {}) {
  const data = item._source?.system ?? item.system;
  if (rules.quantity === "single" || (!rules.quantity && data?.quantity === undefined)) return { count: 1, path: null };
  const path = rules.quantity ? pathFor(rules.quantity)
    : (typeof data.quantity === "object" ? "quantity.value" : "quantity");
  const count = read(data, path);
  return { count: valid(count) ? count : null, path };
}

export function preparePurchase(data, quantity, path) {
  if (path) {
    const parts = path.split(".");
    const key = parts.pop();
    const target = parts.reduce((value, part) => value[part], data.system);
    target[key] = quantity;
  }
  for (const key of ["equipped", "stashed"]) {
    if (typeof data.system?.[key] === "boolean") data.system[key] = false;
  }
  if (typeof data.system?.light?.active === "boolean") data.system.light.active = false;
}
