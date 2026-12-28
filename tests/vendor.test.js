import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildVendor } from "../tools/build.mjs";
import {
  activeSources, bulkEdit, defaultShop, gear, normalizeShop, offer, quote, resale, setIncluded, setQuantity, setSource, stock, validateShop,
} from "../scripts/model.js";
import { MODULE, change, copper, money, parseVendorFunds, purse, setPurse, systemRules, vendorTypes } from "../scripts/system.js";
import { bindDirectory, bindToken, registerInteractions } from "../scripts/interaction.js";
import { catalogue, checkout, inspectOffer, saveShop, tradeRequest } from "../scripts/trade.js";
import { createRequests } from "../scripts/requests.js";
import { createVendorUI } from "../scripts/ui.js";
import { bulkEditor, detail, frame, inspection, list, rowId, sourceLabels, sourcePanel, totals, visible } from "../scripts/view.js";

const packId = "supplies.gear";
const collection = entries => {
  const index = new Map(entries.map(entry => [entry.id, entry]));
  Object.defineProperty(index, "contents", { get: () => Array.from(index.values()) });
  return index;
};

function item(id = "bag", cost = { gp: 1 }, lot = 1) {
  const data = {
    _id: id, name: "Gear " + id, type: "Basic", img: "item.svg", folder: "packFolder",
    system: { quantity: 7, cost, equipped: false, stashed: false }, effects: [{ name: "Bonus" }],
    flags: { "item-piles": { system: { quantityForPrice: lot } } }, ownership: { default: 3 },
  };
  return { ...data, id, uuid: `Compendium.${packId}.Item.${id}`, toObject: () => structuredClone(data) };
}

function updateFields(target, data) {
  for (const [path, value] of Object.entries(data)) {
    const keys = path.split(".");
    const last = keys.pop();
    const parent = keys.reduce((obj, key) => obj[key] ??= {}, target);
    parent[last] = value;
  }
}

function fixture() {
  const gm = { id: "gm", isGM: true, active: true };
  const user = { id: "player", active: true };
  const vendor = { id: "npc", name: "Shop", type: "NPC" };
  const actor = {
    id: "pc", name: "Hero", type: "Player", items: collection([]), system: { coins: { gp: 3, sp: 4, cp: 2 } },
    testUserPermission: (who, level) => who === user && level === "OWNER",
    async update(data) { updateFields(actor, data); },
    async createEmbeddedDocuments(type, [data]) {
      assert.equal(type, "Item");
      actor.items.set(data._id, { ...data, id: data._id });
    },
    async updateEmbeddedDocuments(type, [data]) {
      updateFields(actor.items.get(data._id), data);
    },
    async deleteEmbeddedDocuments(type, [id]) { actor.items.delete(id); },
  };
  const items = [item(), item("lot", { cp: 5 }, 3), item("blank", null)];
  const pack = {
    id: packId, collection: packId, documentName: "Item",
    testUserPermission: (who, level) => level === "OBSERVER",
    getDocuments: async () => items,
  };
  const packs = collection([pack]);
  // Exercise the version 1.0 single-pack save format on existing worlds.
  const shop = { open: true, pack: packId, excluded: [], prices: {}, margin: 0, buyback: 50 };
  let saved = { npc: shop };
  const settings = {};
  const game = {
    system: { id: "shadowdark" }, documentTypes: { Actor: ["NPC", "Player"] },
    user: gm, users: Object.assign(collection([gm, user]), { activeGM: gm }), packs,
    actors: collection([actor, vendor]),
    settings: {
      get: (module, key) => { assert.equal(module, MODULE); return key === "shops" ? saved : settings[key] ?? ""; },
      set: async (module, key, value) => { saved = structuredClone(value); },
    },
  };
  let index = 0;
  const runtime = { randomID: () => "new" + (++index) };
  const offers = () => stock(gear(items, systemRules(game)), shop, systemRules(game));
  const buy = (lots = 1, id = "bag") => tradeRequest("npc", actor, offers().find(o => o.item.id === id), "buy", lots);
  const sell = lots => tradeRequest("npc", actor, resale(actor.items.contents, offers())[0], "sell", lots);
  const run = request => checkout(game, user.id, request, runtime, Date.now() + 25000);
  return { game, runtime, gm, user, vendor, actor, items, pack, shop, offers, buy, sell, run, settings };
}

test("automatic stock follows the selected pack, and exclusions and custom prices stay local to each NPC", async () => {
  const { shop, items, game, offers } = fixture();
  const entry = { documentName: "Item" };
  assert.equal(defaultShop(new Map([["world.gear", entry], [packId, entry]]), game.system.id).sources[0].pack, packId);
  assert.equal(defaultShop(new Map([["shadowdark.gear", entry]]), game.system.id).sources[0].pack, "shadowdark.gear");
  assert.equal(shop.buyback, 50);
  const edited = { ...shop, excluded: ["lot"], prices: { blank: 30 }, margin: -20 };
  const previous = JSON.stringify(shop);
  await saveShop(game, "npc", edited, previous);
  items.push(item("new"), { ...item("other"), type: "Spell" });
  assert.deepEqual(stock(gear(items, systemRules(game)), edited, systemRules(game)).map(o => [o.item.id, o.buy]), [["bag", 80], ["blank", 24], ["new", 80]]);
  assert.equal(offers().length, 4);
  assert.equal(offers().find(o => o.item.id === "blank").buy, null);
  await assert.rejects(saveShop(game, "npc", shop, previous), /changed/);
  game.user = game.users.get("player");
  await assert.rejects(saveShop(game, "npc", shop, previous), /GM/);
});

const secondId = "world.outfitters";

async function twoPacks() {
  const f = fixture();
  const { shop, game, pack } = f;
  const copy = { ...item("bag"), pack: secondId, uuid: "Compendium.world.outfitters.Item.bag" };
  const extra = [copy];
  const second = { ...pack, collection: secondId, id: secondId, getDocuments: async () => extra };
  game.packs.set(secondId, second);
  shop.excluded = ["lot"];
  shop.prices = { bag: 110 };
  const draft = normalizeShop(structuredClone(shop));
  setSource(draft, secondId, true);
  draft.sources[1].prices.bag = 40;
  await saveShop(game, "npc", draft, JSON.stringify(shop));
  const saved = game.settings.get(MODULE, "shops").npc;
  const load = () => catalogue(game, saved, f.user, systemRules(game));
  const rows = async () => {
    const data = await load();
    return stock(data.items, saved, systemRules(game), data.complete);
  };
  return { ...f, original: shop, shop: saved, load, rows, extra, second, copy };
}

test("legacy vendors gain independent sources and keep the original exclusions and prices", async () => {
  const { original, shop, items, rows, extra, copy } = await twoPacks();
  assert.equal(original.sources, undefined);
  assert.equal(shop.pack, undefined);
  assert.equal(shop.sources.length, 2);
  assert.deepEqual(shop.sources[0], { pack: packId, excluded: ["lot"], prices: { bag: 110 } });
  assert.deepEqual(shop.sources[1], { pack: secondId, excluded: [], prices: { bag: 40 } });
  const bags = visible(await rows(), "bag", "");
  assert.deepEqual(new Set(bags.map(rowId)), new Set([items[0].uuid, copy.uuid]));
  assert.equal(visible(bags, "", "", packId)[0].buy, 110);
  assert.equal(visible(bags, "", "", secondId)[0].buy, 40);
  extra.push({ ...item("lot"), pack: secondId, uuid: "Compendium.world.outfitters.Item.lot" });
  assert.equal(visible(await rows(), "lot", "").length, 1);
  setIncluded(shop, [copy], false);
  assert.deepEqual(visible(await rows(), "bag", "").map(rowId), [items[0].uuid]);
  assert.equal(resale([{ ...items[0], flags: {} }], await rows()).length, 0);
  setIncluded(shop, [items[0], copy], false);
  assert.deepEqual(visible(await rows(), "bag", ""), []);
  setIncluded(shop, [copy], true);
  assert.deepEqual(visible(await rows(), "bag", "").map(rowId), [copy.uuid]);
  assert.deepEqual(original.excluded, ["lot"]);
});

test("two NPCs selling from the same packs keep independent exclusions and prices", async () => {
  const { shop, game, copy, load, rows } = await twoPacks();
  game.actors.set("other", { type: "NPC", id: "other", name: "Other vendor" });
  const other = structuredClone(shop);
  setIncluded(other, [copy], false);
  other.sources[0].prices.bag = 77;
  await saveShop(game, "other", other, undefined);
  const saved = game.settings.get(MODULE, "shops");
  const { items } = await load();
  assert.deepEqual(visible(stock(items, saved.other), "bag", "").map(row => row.buy), [77]);
  assert.deepEqual(visible(await rows(), "bag", "").map(row => row.buy).sort((a, b) => a - b), [40, 110]);
  assert.deepEqual(saved.npc, shop);
});

test("bulk edits target only filtered pack entries and leave the saved shop untouched until save", async () => {
  const { shop, game, load, copy, items } = await twoPacks();
  const before = structuredClone(shop);
  const rows = (await load()).items.map(item => ({ item }));
  const targets = visible(rows, "BaG", "Basic", secondId).map(row => row.item);
  assert.deepEqual(targets, [copy]);
  const edited = bulkEdit(shop, targets, { price: 99, stock: 0, included: false });
  assert.deepEqual(shop, before);
  assert.deepEqual(edited.sources[0], before.sources[0]);
  assert.deepEqual(edited.sources[1], { pack: secondId, excluded: ["bag"], prices: { bag: 99 }, quantities: { bag: 0 } });
  const next = bulkEdit(edited, [copy, items[1]], { stock: 6, included: true });
  assert.equal(next.sources[1].prices.bag, 99);
  assert.equal(next.sources[0].quantities.lot, 6);
  assert.equal(next.sources[1].quantities.bag, 6);
  assert.deepEqual(next.sources.map(s => s.excluded), [[], []]);
  const cleared = bulkEdit(next, [copy], { price: null, stock: null });
  assert.deepEqual(cleared.sources[1], { pack: secondId, excluded: [], prices: {} });
  assert.equal(cleared.sources[0].quantities.lot, 6);
  assert.equal(cleared.sources[0].prices.bag, 110);
  assert.deepEqual(game.settings.get(MODULE, "shops").npc, before);
  await saveShop(game, "npc", cleared, JSON.stringify(before));
  assert.deepEqual(game.settings.get(MODULE, "shops").npc, cleared);
});

test("bulk changes are all-or-nothing, retain disabled packs and use individual units for lots", async () => {
  const { shop, items, copy } = await twoPacks();
  setSource(shop, secondId, false);
  const before = structuredClone(shop);
  for (const invalid of [{ price: 0 }, { stock: -1 }, { price: 1.5 }, { stock: NaN }, { price: Number.MAX_SAFE_INTEGER }]) {
    assert.throws(() => bulkEdit(shop, items, { included: true, ...invalid }));
  }
  assert.throws(() => bulkEdit(shop, [...items, copy], { stock: 0 }), /compendium/);
  assert.deepEqual(shop, before);
  const next = bulkEdit(shop, items, { stock: 7, price: 10, included: true });
  assert.deepEqual(next.sources[1], before.sources[1]);
  assert.deepEqual(quote(stock(items, next)[1], "buy", 2, 20), { amount: 20, quantity: 6, after: 0, stockAfter: 1 });
  assert.deepEqual(bulkEdit(next, items, {}), next);
});

test("checkout and buyback follow the exact source even with duplicate item IDs and names", async () => {
  const { rows, actor, run, shop, items, copy } = await twoPacks();
  const buy = id => rows().then(offers => tradeRequest("npc", actor, visible(offers, "bag", "", id)[0], "buy", 1));
  const first = await buy(packId);
  const second = await buy(secondId);
  await assert.rejects(run({ ...second, source: first.source }), /price/);
  await run(second);
  await run(first);
  assert.equal(copper(actor.system.coins), 192);
  assert.deepEqual(actor.items.contents.map(i => i.flags[MODULE].source), [copy.uuid, items[0].uuid]);
  const sell = tradeRequest("npc", actor, resale(actor.items.contents, await rows())[0], "sell", 1);
  setIncluded(shop, [copy], false);
  await assert.rejects(run(sell), /changed/);
  await assert.rejects(run(second), /changed/);
  assert.deepEqual(resale(actor.items.contents, await rows()).map(row => row.item.uuid), [items[0].uuid]);
  setIncluded(shop, [copy], true);
  await run(sell);
  assert.equal(copper(actor.system.coins), 212);
  assert.equal(actor.items.size, 1);
  setSource(shop, secondId, false);
  await assert.rejects(run(second), /compendium/);
});

test("removed packs retain settings, duplicate sources are rejected and open shops need stock", async () => {
  const { shop, rows, copy } = await twoPacks();
  setIncluded(shop, [copy], false);
  setSource(shop, secondId, false);
  assert.deepEqual(activeSources(shop).map(s => s.pack), [packId]);
  setSource(shop, secondId, true);
  setSource(shop, secondId, true);
  assert.equal(shop.sources.length, 2);
  assert.deepEqual(shop.sources[1], { pack: secondId, excluded: ["bag"], prices: { bag: 40 } });
  assert.equal(visible(await rows(), "", "", secondId).length, 0);
  assert.throws(() => validateShop({ ...shop, sources: [...shop.sources, shop.sources[0]] }), /compendiums/);
  assert.throws(() => validateShop({ ...shop, sources: [] }), /at least one/);
  assert.doesNotThrow(() => validateShop({ ...shop, open: false, sources: [] }));
});

test("missing and private packs allow exact trades elsewhere and cannot authorize ambiguous legacy sales", async () => {
  const { rows, actor, run, pack, second, game, items } = await twoPacks();
  const disallowed = tradeRequest("npc", actor, visible(await rows(), "bag", "", secondId)[0], "buy", 1);
  let reads = 0;
  second.testUserPermission = who => who.isGM;
  second.getDocuments = async () => { reads++; return []; };
  await assert.rejects(run(disallowed), /changed/);
  assert.equal(reads, 0);
  const other = await rows();
  assert.equal(visible(other, "", "", secondId).length, 0);
  assert.equal(resale([{ ...items[0], flags: {} }], other).length, 0);
  const allowed = tradeRequest("npc", actor, visible(other, "bag", "", packId)[0], "buy", 1);
  await run(allowed);
  game.packs.delete(secondId);
  await assert.rejects(run(disallowed));
  await run(allowed);
  assert.equal(copper(actor.system.coins), 122);
  pack.getDocuments = async () => { pack.testUserPermission = () => false; return items; };
  await assert.rejects(run(allowed));
  assert.equal(copper(actor.system.coins), 122);
});

test("a removed source is rechecked while awaiting documents and repeated titles have distinct controls", async () => {
  const { pack, second, shop, rows, load, actor, run, copy } = await twoPacks();
  pack.title = second.title = "Stores & <gear>";
  const data = await load();
  const labels = sourceLabels(data.packs);
  assert.notEqual(labels.get(packId), labels.get(secondId));
  const panel = sourcePanel(shop, data.items, labels, secondId);
  assert.match(panel, /Stores &amp; &lt;gear&gt;/);
  assert.match(panel, /2 of 3 included/);
  const markup = list((await rows()), "buy", shop, copy.uuid, {}, "cp", labels);
  assert.match(markup, /data-id="Compendium.world.outfitters.Item.bag" aria-pressed="true"/);
  assert.doesNotMatch(markup, /<gear>/);
  const request = tradeRequest("npc", actor, visible(await rows(), "bag", "", secondId)[0], "buy", 1);
  second.getDocuments = async () => { setSource(shop, secondId, false); return [copy]; };
  await assert.rejects(run(request), /changed/);
  assert.equal(actor.items.size, 0);
});

async function limited(quantities, funds) {
  const f = fixture();
  const { game, shop, actor, items } = f;
  const draft = normalizeShop(structuredClone(shop));
  if (quantities) draft.sources[0].quantities = quantities;
  if (funds !== undefined) draft.funds = funds;
  await saveShop(game, "npc", draft, JSON.stringify(shop));
  const current = () => game.settings.get(MODULE, "shops").npc;
  const remaining = id => current().sources[0].quantities?.[id];
  const offers = () => stock(items, current(), systemRules(game));
  const buy = (lots = 1, id = "bag") => tradeRequest("npc", actor, offers().find(o => o.item.id === id), "buy", lots);
  const sell = lots => tradeRequest("npc", actor, resale(actor.items.contents, offers())[0], "sell", lots);
  return { ...f, current, remaining, offers, buy, sell };
}

test("vendor funds support coins and single currencies, distinguish zero from unlimited and reject invalid amounts", () => {
  assert.equal(parseVendorFunds("  ", "cp"), undefined);
  assert.equal(parseVendorFunds("0", "cp"), 0);
  assert.equal(parseVendorFunds("123", "cp"), 123);
  assert.equal(parseVendorFunds("1 gp 2 sp 3 cp", "cp"), 123);
  assert.equal(parseVendorFunds("1PP 2gp 1ep 5sp", "cp"), 1300);
  assert.equal(parseVendorFunds("99", "credits"), 99);
  for (const bad of ["-1", "3.5", "1e2", "1 gp -2 cp", "1 x", "9007199254740992", "9007199254740991gp"]) {
    assert.throws(() => parseVendorFunds(bad, "cp"));
  }
  assert.throws(() => parseVendorFunds("3 gp", "credits"));
  const { shop } = fixture();
  for (const bad of [-1, null, 0.1, NaN, "1", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateShop({ ...shop, funds: bad }), /Vendor funds/);
  }
  assert.doesNotThrow(() => validateShop({ ...shop, funds: 0 }));
});

test("legacy vendors remain unlimited until the GM sets a balance, including when stock is limited", async () => {
  const { game, run, buy, sell, current, remaining } = await limited({ bag: 1 });
  assert.equal(current().funds, undefined);
  await run(buy());
  assert.equal(current().funds, undefined);
  assert.equal(remaining("bag"), 0);
  const limitedShop = { ...current(), funds: 50 };
  await saveShop(game, "npc", limitedShop, JSON.stringify(current()));
  await run(sell(1));
  assert.equal(current().funds, 0);
  const cleared = structuredClone(current());
  delete cleared.funds;
  await saveShop(game, "npc", cleared, JSON.stringify(current()));
  await run(buy());
  await run(sell(1));
  assert.equal(current().funds, undefined);
  assert.equal(remaining("bag"), 1);
});

test("cash changes by the adjusted lot total in both directions even with unlimited stock", async () => {
  const { game, actor, current, run, buy, sell } = await limited(undefined, 0);
  await saveShop(game, "npc", { ...current(), margin: 30, buyback: 50 }, JSON.stringify(current()));
  const request = buy(2, "lot");
  assert.equal(request.amount, 14);
  assert.equal(request.quantity, 6);
  assert.equal(request.vendorFunds, undefined);
  assert.equal(request.fundsAfter, undefined);
  await run({ ...request, vendorFunds: 800, fundsAfter: 9999 });
  assert.equal(current().funds, 14);
  assert.equal(copper(actor.system.coins), 328);
  await run(sell(1));
  assert.equal(current().funds, 10);
  assert.equal(copper(actor.system.coins), 332);
  assert.equal(current().sources[0].quantities, undefined);
  assert.equal(actor.items.contents[0].system.quantity, 3);
  await saveShop(game, "npc", { ...current(), funds: Number.MAX_SAFE_INTEGER }, JSON.stringify(current()));
  assert.throws(() => buy(), /vendor’s funds/);
});

test("the GM sees the shop balance, while players get only their own purse and a generic refusal", () => {
  const { shop, vendor, actor, offers } = fixture();
  shop.funds = 98765;
  const args = { vendor, vendors: [vendor], actor, players: [actor], saved: { npc: shop },
    draft: shop, items: [], packs: [] };
  assert.match(frame({ ...args, gm: true, mode: "manage" }), /name="funds"[^>]+value="987 gp 6 sp 5 cp"/);
  assert.match(frame({ ...args, gm: true, mode: "buy" }), /Vendor funds · 987 gp 6 sp 5 cp/);
  for (const mode of ["manage", "sell", "buy"]) {
    const view = frame({ ...args, gm: false, mode });
    assert.doesNotMatch(view, /Vendor funds|987|name="funds"|mv-vendor-balance/);
    assert.match(view, /3 gp 4 sp 2 cp/);
  }
  const sale = { ...offers()[0], vendorFunds: 17, available: 2 };
  const refusal = totals(sale, "sell", actor, 1, true, true);
  assert.match(refusal, /can’t afford/);
  assert.doesNotMatch(refusal, /17|1 sp 7 cp|data-do="trade"/);
});

test("simultaneous sales cannot overdraw a vendor or restore the balance through a stale GM save", async () => {
  const { game, actor, current, remaining, offers, sell, run } = await limited({ bag: 0 }, 50);
  const other = fixture().actor;
  other.id = "second";
  other.testUserPermission = user => user.id === "other";
  game.actors.set(other.id, other);
  game.users.set("other", { id: "other", active: true });
  for (const trader of [actor, other]) {
    await trader.createEmbeddedDocuments("Item", [{ ...item().toObject(), system: { quantity: 1 } }]);
  }
  const stale = structuredClone(current());
  const second = tradeRequest("npc", other, resale(other.items.contents, offers())[0], "sell", 1);
  const results = await Promise.allSettled([
    run(sell(1)),
    checkout(game, "other", { ...second, fundsAfter: 1000 }, {}, Date.now() + 25000),
    saveShop(game, "npc", { ...stale, margin: 5 }, JSON.stringify(stale)),
  ]);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected", "rejected"]);
  assert.match(results[1].reason.message, /can’t afford/);
  assert.match(results[2].reason.message, /changed/);
  assert.equal(current().funds, 0);
  assert.equal(remaining("bag"), 1);
  assert.equal(copper(actor.system.coins), 392);
  assert.equal(copper(other.system.coins), 342);
  assert.equal(actor.items.size, 0);
  assert.equal(other.items.size, 1);
});

test("a vendor shares funds across packs while another NPC has its own balance", async () => {
  const { game, shop, rows, run, actor, copy } = await twoPacks();
  const current = () => game.settings.get(MODULE, "shops");
  await saveShop(game, "npc", { ...shop, funds: 0 }, JSON.stringify(shop));
  game.actors.set("other", { type: "NPC", id: "other", name: "Other vendor" });
  await saveShop(game, "other", { ...structuredClone(shop), funds: 60 }, undefined);
  const offered = await rows();
  const buy = id => tradeRequest("npc", actor, visible(offered, "bag", "", id)[0], "buy", 1);
  await run(buy(packId));
  await run(buy(secondId));
  assert.equal(current().npc.funds, 150);
  const sell = resale(actor.items.contents, stock([copy], current().other))[0];
  await run(tradeRequest("other", actor, sell, "sell", 1));
  assert.equal(current().npc.funds, 150);
  assert.equal(current().other.funds, 40);
});

test("stock defaults to unlimited, accepts zero and clears back to unlimited without a registry write on trades", async () => {
  const { shop, game, run, buy, sell, items } = fixture();
  const draft = normalizeShop(structuredClone(shop));
  const source = draft.sources[0];
  assert.equal(offer(items[0], draft).inStock, undefined);
  for (const bad of [-1, 0.1, null, NaN, "2", Number.MAX_SAFE_INTEGER + 1]) {
    setQuantity(source, "bag", bad);
    assert.throws(() => validateShop(draft), /Stock/);
  }
  setQuantity(source, "bag", 0);
  validateShop(draft);
  assert.equal(offer(items[0], draft).inStock, 0);
  setSource(draft, packId, false);
  setSource(draft, packId, true);
  assert.equal(offer(items[0], draft).inStock, 0);
  setQuantity(source, "bag", undefined);
  assert.equal(source.quantities, undefined);
  await saveShop(game, "npc", draft, JSON.stringify(shop));
  game.settings.set = async () => assert.fail("unlimited stock should not be written");
  await run(buy(2));
  await run(sell(1));
  assert.match(detail(offer(items[0], draft), "buy"), /Unlimited stock/);
});

test("a purchase removes units, a sale replenishes the matching stock, and zero prevents only purchases", async () => {
  const { run, actor, remaining, buy, sell, offers, current, items } = await limited({ bag: 2, lot: 7 });
  const stale = buy();
  const before = items[0].toObject();
  const forged = { ...buy(2), stockAfter: 500, inStock: 9999 };
  await run(forged);
  assert.equal(remaining("bag"), 0);
  assert.equal(remaining("lot"), 7);
  assert.deepEqual(items[0].toObject(), before);
  assert.throws(() => buy(), /Sold out/);
  await assert.rejects(run(stale), /Sold out/);
  assert.equal(copper(actor.system.coins), 142);
  assert.match(list(offers(), "buy", current()), /Sold out/);
  assert.doesNotMatch(detail(offers()[0], "buy"), /name="lots"/);
  assert.match(detail(resale(actor.items.contents, offers())[0], "sell"), /name="lots"/);
  await run(sell(1));
  assert.equal(remaining("bag"), 1);
  await run(sell(1));
  assert.equal(remaining("bag"), 2);
  assert.equal(actor.items.size, 0);
  assert.equal(copper(actor.system.coins), 242);
});

test("lot trades debit and return every unit and leave partial lots unavailable", async () => {
  const { run, remaining, buy, sell, offers, actor } = await limited({ lot: 7 });
  assert.match(detail(offers()[1], "buy"), /max="2"/);
  assert.throws(() => buy(3, "lot"), /Only 7/);
  await run(buy(2, "lot"));
  assert.equal(remaining("lot"), 1);
  assert.equal(actor.items.contents[0].system.quantity, 6);
  assert.match(detail(offers()[1], "buy"), /full lot requires 3/);
  await run(sell(1));
  assert.equal(remaining("lot"), 4);
  assert.equal(actor.items.contents[0].system.quantity, 3);
  assert.match(detail(offers()[1], "buy"), /max="1"/);
});

test("Manage and Buy display the same lot size, even before an excluded item is enabled", () => {
  const { shop, items, offers } = fixture();
  const lot = items[1];
  assert.match(list(offers(), "buy", shop), /Lot of 3/);
  shop.excluded = [lot.id];
  assert.match(list([{ item: lot }], "manage", shop), /Lot of 3/);
  assert.match(list([{ item: items[0] }], "manage", shop), /Each/);
  const invalid = item("bad", 10, 0);
  assert.match(list([{ item: invalid }], "manage", shop), /Invalid lot/);
  assert.match(detail(offer(invalid, shop), "buy"), /check the lot size/);
  assert.throws(() => quote(offer(invalid, shop), "buy", 1, 100), /unavailable/);
});

test("Buy filters combine with search, type and source using adjusted prices and complete lots", async () => {
  const { current, offers, buy, run } = await limited({ bag: 0, lot: 2 });
  current().margin = 20;
  const ids = filters => visible(offers(), "gear", "Basic", packId, filters).map(row => row.item.id);
  assert.deepEqual(ids({}), ["bag", "lot", "blank"]);
  assert.deepEqual(ids({ inStock: true }), ["blank"]);
  assert.deepEqual(ids({ affordable: true, balance: 120 }), ["bag", "lot"]);
  assert.deepEqual(ids({ affordable: true, balance: 119 }), ["lot"]);
  assert.deepEqual(ids({ affordable: true, balance: null }), []);
  const both = { affordable: true, inStock: true, balance: 6 };
  assert.deepEqual(ids(both), []);
  current().sources[0].quantities.lot = 3;
  assert.deepEqual(ids(both), ["lot"]);
  assert.deepEqual(visible(offers(), "lot", "", secondId, both), []);
  assert.deepEqual(visible(offers(), "lot", "Weapon", packId, both), []);
  await run(buy(1, "lot"));
  assert.deepEqual(ids(both), []);
});

test("inspection uses the selected source, owned copy and adjusted price without editing anything", async () => {
  const { game, user, shop, actor, second, copy, rows, run } = await twoPacks();
  shop.funds = 18272;
  copy.system.description = "For long journeys.";
  copy.system.subtext = "Handmade";
  second.getDocument = async id => id === copy.id ? copy : null;
  const row = (await rows()).find(entry => entry.item === copy);
  const view = await inspectOffer({ ...game, user }, "npc", actor.id, row);
  const sheet = inspection(view, "cp", "Market & <more>");
  assert.match(sheet, /For long journeys/);
  assert.match(sheet, /Handmade/);
  assert.match(sheet, /Market &amp; &lt;more&gt;/);
  assert.match(sheet, /4 sp/);
  assert.doesNotMatch(sheet, /18272|182 gp|<input|<button|<more>/);
  assert.equal(actor.items.size, 0);
  await run(tradeRequest("npc", actor, row, "buy", 1));
  const [sale] = resale(actor.items.contents, await rows());
  sale.owned.name = "My <bag>";
  sale.owned.system.description = { value: "Worn straps." };
  const owned = await inspectOffer({ ...game, user }, "npc", actor.id, sale);
  const preview = inspection(owned, "cp", "Market");
  assert.match(preview, /My &lt;bag&gt;/);
  assert.match(preview, /Worn straps/);
  assert.match(preview, /2 sp/);
  assert.doesNotMatch(preview, /long journeys/);
  assert.equal(owned.owned.system.quantity, 1);
  actor.testUserPermission = () => false;
  await assert.rejects(inspectOffer({ ...game, user }, "npc", actor.id, sale), /inventory/);
});

test("inspection rechecks access after loading and withholds unidentified descriptions and stats", async () => {
  const { game, user, actor, pack, items, offers, shop } = fixture();
  game.user = user;
  const [row] = offers();
  const preview = () => inspectOffer(game, "npc", actor.id, row);
  items[0].system.identification = { identified: false };
  items[0].system.description = "Secret name";
  items[0].system.subtext = "Secret power";
  assert.doesNotMatch(inspection(row, "credits", "shop"), /Secret/);
  pack.getDocument = async () => { shop.open = false; return items[0]; };
  await assert.rejects(preview(), /available/);
  shop.open = true;
  pack.getDocument = async () => { shop.excluded = ["bag"]; return items[0]; };
  await assert.rejects(preview(), /available/);
  shop.excluded = [];
  pack.getDocument = async () => { pack.testUserPermission = () => false; return items[0]; };
  await assert.rejects(preview(), /available/);
  pack.getDocument = () => assert.fail("Cannot read a private pack");
  await assert.rejects(preview(), /available/);
});

test("availability filters stay on Buy, bulk controls stay in Manage and sold-out gear is inspectable", () => {
  const { vendor, actor, shop, items, offers } = fixture();
  const render = mode => frame({ vendors: [vendor], vendor, players: [actor], actor, saved: { npc: shop },
    mode, gm: true, draft: shop, items, packs: [], buyFilters: { inStock: true, affordable: true } });
  assert.match(render("buy"), /name="inStock" checked/);
  assert.match(render("buy"), /name="affordable" checked/);
  assert.doesNotMatch(render("buy"), /data-do="bulk"/);
  assert.doesNotMatch(render("sell"), /name="inStock"|name="affordable"|data-do="bulk"/);
  assert.match(render("manage"), /data-do="bulk"/);
  assert.doesNotMatch(render("manage"), /name="inStock"|name="affordable"/);
  assert.match(bulkEditor(2, 1, "<marks>"), /2 shown items[\s\S]*&lt;marks&gt;/);
  assert.match(detail({ ...offers()[0], inStock: 0 }, "buy"), /Inspect item[\s\S]*Sold out/);
  assert.match(detail(offers()[2], "buy"), /Inspect item/);
});

test("an overflowing compendium price disables only that offer and still counts for ambiguous resale", async () => {
  const { shop, items, offers, buy, run, actor } = fixture();
  const huge = item("huge", 100_000_000_000_000);
  huge.name = items[0].name;
  items.push(huge);
  const bad = offers().find(row => row.item === huge);
  assert.equal(bad.buy, null);
  assert.equal(bad.sell, null);
  assert.match(list([bad], "buy", shop), /Ask GM/);
  assert.throws(() => buy(1, huge.id), /unavailable/);
  await assert.rejects(run({ ...buy(), source: huge.uuid }), /unavailable/);
  assert.deepEqual(resale([items[0]], offers()), []);
  await run(buy());
  assert.equal(actor.items.size, 1);
  shop.prices.huge = 11;
  await run(buy(1, huge.id));
  assert.equal(copper(actor.system.coins), 231);
  shop.prices.huge = huge.system.cost;
  assert.throws(() => validateShop(shop), /too large/);
});

test("the last unit can only be purchased once, and a stale GM edit cannot restore it", async () => {
  const { game, actor, current, remaining, run, buy } = await limited({ bag: 1 });
  const other = { ...actor, id: "other", items: collection([]), system: structuredClone(actor.system),
    testUserPermission: who => who.id === "second" };
  game.actors.set(other.id, other);
  game.users.set("second", { id: "second", active: true });
  const stale = structuredClone(current());
  const first = buy();
  const second = { ...first, actorId: other.id };
  const results = await Promise.allSettled([
    run(first), checkout(game, "second", second, {}, Date.now() + 25000),
    saveShop(game, "npc", { ...stale, margin: 20 }, JSON.stringify(stale)),
  ]);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected", "rejected"]);
  assert.match(results[1].reason.message, /Sold out/);
  assert.match(results[2].reason.message, /changed/);
  assert.equal(remaining("bag"), 0);
  assert.equal(actor.items.size, 1);
  assert.equal(other.items.size, 0);
  assert.equal(copper(other.system.coins), 342);
});

test("a second GM edits through the active GM without restoring another shop's sold stock or funds", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { game, runtime, gm, current, remaining, actor, run, buy, settings } = await limited({ bag: 1 }, 0);
  const other = { id: "other", active: true, isGM: true };
  game.users.set(other.id, other);
  game.actors.set("second", { id: "second", type: "NPC" });
  const second = { ...game, user: other };
  const receiver = createRequests(game, runtime);
  const sender = createRequests(second, {
    randomID: runtime.randomID,
    async send(data) {
      assert.deepEqual(data.whisper, [other.id, gm.id]);
      const message = {
        ...structuredClone(data), id: runtime.randomID(), author: other, timestamp: Date.now(),
        async update(changes) {
          assert.equal(changes["flags.mk-vendor.-=request"], null);
          updateFields(message, changes);
          sender.updated(message, changes, {}, gm.id);
        },
      };
      await receiver.created(message, {}, other.id);
      return message;
    },
  });
  const draft = structuredClone(current());
  const previous = JSON.stringify(draft);
  await assert.rejects(saveShop(second, "second", draft), /active GM/);
  await Promise.all([run(buy()), sender.submit({ action: "save", vendorId: "second", draft })]);
  assert.deepEqual(game.settings.get(MODULE, "shops").second, draft);
  await assert.rejects(sender.submit({ action: "save", vendorId: "npc", draft, previous }), /changed/);
  assert.equal(remaining("bag"), 0);
  assert.equal(current().funds, 100);
  assert.equal(actor.items.size, 1);
  settings.wallet = "vendor";
  await sender.submit({ action: "purse", actorId: actor.id, previous: 0, amount: 20 });
  assert.equal(actor.flags[MODULE].balance, 20);
  other.hasPermission = () => false;
  await assert.rejects(sender.submit({ action: "save", vendorId: "second", draft, previous }), /world settings/);
});

test("a player cannot forward GM edits or claim a GM identity in the request", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { game, gm, user, shop, actor, settings, runtime } = fixture();
  settings.wallet = "vendor";
  const receiver = createRequests(game, runtime);
  for (const request of [
    { action: "save", vendorId: "npc", previous: JSON.stringify(shop), draft: { ...shop, margin: 99 } },
    { action: "purse", actorId: actor.id, amount: 999, previous: 0 },
  ]) {
    const message = {
      author: user, whisper: [gm.id, user.id], id: runtime.randomID(), timestamp: Date.now(),
      flags: { [MODULE]: { gm: gm.id, id: runtime.randomID(), status: "pending", request: { ...request, userId: gm.id } } },
      async update(changes) { updateFields(message, changes); },
    };
    assert.equal(receiver.created({ ...message, author: null, whisper: [gm.id] }, {}, undefined), undefined);
    await receiver.created(message, {}, user.id);
    assert.equal(message.flags[MODULE].status, "failed");
    assert.match(message.flags[MODULE].result, /connected GM/);
  }
  assert.equal(game.settings.get(MODULE, "shops").npc.margin, 0);
  assert.equal(purse(actor, systemRules(game)).balance, 0);
});

test("queued edits recheck the active GM, the sender and the deadline before writing", async () => {
  const { game, shop, actor, settings } = fixture();
  const other = { id: "other", active: true, isGM: true };
  game.users.set(other.id, other);
  settings.wallet = "vendor";
  const origin = { userId: other.id, deadline: Date.now() + 25000 };
  const save = () => saveShop(game, "npc", { ...shop, margin: 20 }, JSON.stringify(shop), origin);
  const demoted = save();
  other.isGM = false;
  await assert.rejects(demoted, /connected GM/);
  other.isGM = true;
  await assert.rejects(setPurse(game, actor, 10, 0, { ...origin, deadline: Date.now() - 1 }), /expired/);
  const pending = [save(), setPurse(game, actor, 10, 0, origin)];
  game.users.activeGM = other;
  await Promise.all(pending.map(result => assert.rejects(result, /active GM/)));
  assert.equal(game.settings.get(MODULE, "shops").npc.margin, 0);
  assert.equal(purse(actor, systemRules(game)).balance, 0);
});

test("purse edits wait for checkout, reject stale balances and recover after a cancelled trade", async () => {
  const { game, actor, settings, runtime, buy, run } = fixture();
  settings.wallet = "vendor";
  const requests = createRequests(game, runtime);
  const edit = (previous, amount) => requests.submit({ action: "purse", actorId: actor.id, previous, amount });
  await edit(0, 250);
  const purchase = run(buy());
  const stale = edit(250, 500);
  await purchase;
  await assert.rejects(stale, /purse changed/);
  assert.equal(actor.flags[MODULE].balance, 150);
  await assert.rejects(edit(250, 600), /purse changed/);
  actor.createEmbeddedDocuments = async () => [];
  await Promise.all([assert.rejects(run(buy()), /unchanged/), edit(150, 300)]);
  assert.equal(actor.flags[MODULE].balance, 300);
  actor.update = async () => {};
  await assert.rejects(edit(300, 10), /not confirmed/);
});

test("matching IDs in two compendiums and two vendor shops keep separate counts on both sides", async () => {
  const { game, shop, rows, run, actor, copy } = await twoPacks();
  const current = () => game.settings.get(MODULE, "shops");
  setQuantity(shop.sources[0], "bag", 5);
  setQuantity(shop.sources[1], "bag", 1);
  game.actors.set("other", { type: "NPC", id: "other", name: "Other vendor" });
  await saveShop(game, "other", structuredClone(shop), undefined);
  const request = tradeRequest("npc", actor, visible(await rows(), "bag", "", secondId)[0], "buy", 1);
  await run(request);
  assert.equal(current().npc.sources[1].quantities.bag, 0);
  assert.equal(current().npc.sources[0].quantities.bag, 5);
  assert.equal(current().other.sources[1].quantities.bag, 1);
  const offerRows = stock([copy], current().other);
  const sell = tradeRequest("other", actor, resale(actor.items.contents, offerRows)[0], "sell", 1);
  await run(sell);
  assert.equal(current().other.sources[1].quantities.bag, 2);
  assert.equal(current().other.sources[0].quantities.bag, 5);
  assert.equal(current().npc.sources[1].quantities.bag, 0);
});

test("Foundry 13 restores both balances and stock on rejected inventory, payment and shop updates", async () => {
  for (const reject of ["create", "payment", "reservation"]) {
    const { run, buy, remaining, current, actor, game } = await limited({ bag: 1 }, 19);
    if (reject === "create") actor.createEmbeddedDocuments = async () => [];
    if (reject === "payment") actor.update = async () => {};
    if (reject === "reservation") game.settings.set = async () => {};
    await assert.rejects(run(buy()), /unchanged/);
    assert.equal(current().funds, 19);
    assert.equal(remaining("bag"), 1);
    assert.equal(copper(actor.system.coins), 342);
    assert.equal(actor.items.size, 0);
  }
  const { run, buy, sell, remaining, current, actor } = await limited({ bag: 1 }, 19);
  await run(buy());
  actor.deleteEmbeddedDocuments = async () => [];
  await assert.rejects(run(sell(1)), /unchanged/);
  assert.equal(current().funds, 119);
  assert.equal(remaining("bag"), 0);
  assert.equal(copper(actor.system.coins), 242);
  assert.equal(actor.items.size, 1);
});

test("Foundry 14 batches stock and vendor funds in one Setting with the actor and item", async () => {
  const { run, buy, sell, remaining, current, actor, runtime, game } = await limited({ bag: 3 }, 25);
  const read = game.settings.get;
  game.settings.get = (module, key, options) => options?.document && key === "shops"
    ? { _id: "shopSetting" } : read(module, key);
  const counts = [];
  runtime.modifyBatch = async ([wallet, item, setting]) => {
    assert.equal(setting.documentName, "Setting");
    assert.equal(setting.action, "update");
    assert.equal(setting.updates[0]._id, "shopSetting");
    const registry = JSON.parse(setting.updates[0].value);
    counts.push([registry.npc.sources[0].quantities.bag, registry.npc.funds]);
    await actor.update(wallet.updates[0]);
    await actor[item.action + "EmbeddedDocuments"]("Item", item.data ?? item.ids ?? item.updates);
    await game.settings.set(MODULE, "shops", registry);
  };
  await run(buy(2));
  await run(sell(1));
  assert.deepEqual(counts, [[1, 225], [2, 175]]);
  runtime.modifyBatch = async ([,, setting]) => { throw new Error("Rejected " + setting.updates[0].value); };
  await assert.rejects(run(buy()), error => {
    assert.match(error.message, /cancelled/);
    assert.doesNotMatch(error.message, /funds|275/);
    assert.match(error.cause.message, /"funds":275/);
    return true;
  });
  assert.equal(current().funds, 175);
  assert.equal(remaining("bag"), 2);
  assert.equal(copper(actor.system.coins), 192);
  assert.equal(actor.items.size, 1);
});

test("coin math, markup, discount, whole lots and configurable buyback are deterministic", () => {
  const { shop, items } = fixture();
  assert.equal(copper({ gp: 2, sp: null, cp: 9 }), 209);
  assert.deepEqual(change(408), { gp: 4, sp: 0, cp: 8 });
  assert.equal(money(106), "1 gp 6 cp");
  assert.equal(copper({ cp: -1 }), null);
  for (const [margin, rate, buy, sell] of [[20, 50, 120, 60], [-30, 75, 70, 53], [-99, 50, 1, 1], [0, 0, 100, 0]]) {
    const row = offer(items[0], { ...shop, margin, buyback: rate });
    assert.deepEqual([row.buy, row.sell], [buy, sell]);
  }
  for (const invalid of [{ margin: -100 }, { margin: NaN }, { buyback: 101 }, { prices: { bag: -1 } }]) {
    assert.throws(() => validateShop({ ...shop, ...invalid }));
  }
  const row = offer(items[1], shop);
  assert.deepEqual(quote(row, "buy", 2, 100), { amount: 10, quantity: 6, after: 90 });
  for (const lots of [0, 1.5, 1000, -1, NaN, "2"]) assert.throws(() => quote(row, "buy", lots, 100));
  assert.throws(() => quote(offer(items[2], shop), "buy", 1, 100), /unavailable/);
  assert.throws(() => quote(row, "buy", 5, 20), /need/);
});

test("purchase and partial then complete resale preserve native effects and compendium data", async () => {
  const { run, buy, sell, actor, items, shop } = fixture();
  const original = items[1].toObject();
  await run(buy(2, "lot"));
  const owned = actor.items.contents[0];
  assert.equal(copper(actor.system.coins), 332);
  assert.equal(owned.system.quantity, 6);
  assert.equal(owned.flags[MODULE].source, items[1].uuid);
  assert.equal(owned._stats.compendiumSource, items[1].uuid);
  assert.equal(owned.ownership, undefined);
  assert.equal(owned.folder, null);
  assert.deepEqual(owned.effects, original.effects);
  assert.deepEqual(items[1].toObject(), original);
  shop.buyback = 80;
  await run(sell(1));
  assert.equal(copper(actor.system.coins), 336);
  assert.equal(owned.system.quantity, 3);
  await run(sell(1));
  assert.equal(copper(actor.system.coins), 340);
  assert.equal(actor.items.size, 0);
});

test("eligible legacy and sourced items use vendor costs and respect exclusions and current stack size", async () => {
  const { actor, run, buy, sell, shop, offers } = fixture();
  await run(buy(2));
  const owned = actor.items.contents[0];
  owned.system.cost.gp = 99999;
  assert.equal(sell(1).amount, 50);
  const request = sell(2);
  owned.system.quantity = 1;
  await assert.rejects(run(request), /changed/);
  for (const flag of ["equipped", "stashed", "lost", "broken"]) {
    owned.system[flag] = true;
    assert.equal(resale([owned], offers()).length, 0);
    owned.system[flag] = false;
  }
  shop.excluded = ["bag"];
  assert.equal(resale([owned], offers()).length, 0);
  shop.excluded = [];
  owned.flags[MODULE].source = "Compendium.other.gear.Item.bag";
  assert.equal(resale([owned], offers()).length, 0);
  delete owned.flags[MODULE];
  delete owned._stats;
  assert.equal(resale([owned], offers()).length, 1);
  const namesake = { ...item("other"), name: owned.name };
  const ambiguous = [offers()[0].item, namesake];
  assert.equal(resale([owned], stock(ambiguous, shop)).length, 0);
  shop.excluded = ["other"];
  assert.equal(resale([owned], stock(ambiguous, shop)).length, 0);
});

test("the GM rejects stale, unauthorized, malformed and unaffordable purchases without writes", async () => {
  for (const change of [
    f => { f.shop.open = false; }, f => { f.actor.type = "NPC"; }, f => { f.vendor.type = "Player"; },
    f => { f.actor.testUserPermission = () => false; }, f => { f.pack.testUserPermission = () => false; },
    f => { f.game.users.activeGM = null; }, f => { f.user.active = false; }, f => { f.shop.excluded = ["bag"]; },
    f => { f.shop.margin = 20; }, f => { f.items.shift(); }, f => { f.request.amount = 0; },
    f => { f.request.lots = -5; }, f => { f.request.quantity = 20; }, f => { f.request.side = "invalid"; },
    f => { f.actor.system.coins = { gp: 0, sp: 1, cp: 0 }; },
    f => { f.pack.getDocuments = async () => { f.shop.open = false; return f.items; }; },
  ]) {
    const f = fixture();
    f.request = f.buy();
    change(f);
    const before = structuredClone(f.actor.system.coins);
    await assert.rejects(f.run(f.request));
    assert.deepEqual(f.actor.system.coins, before);
    assert.equal(f.actor.items.size, 0);
  }
});

test("Foundry 13 restores exact coins after a cancelled item write and handles post-commit hook failures", async () => {
  const { run, buy, actor, sell } = fixture();
  actor.system.coins = { gp: 1, sp: 15, cp: 12 };
  const create = actor.createEmbeddedDocuments;
  actor.createEmbeddedDocuments = async () => [];
  await assert.rejects(run(buy()), /unchanged/);
  assert.deepEqual(actor.system.coins, { gp: 1, sp: 15, cp: 12 });
  actor.createEmbeddedDocuments = async (...args) => { await create(...args); throw new Error("late hook"); };
  await run(buy());
  assert.equal(copper(actor.system.coins), 162);
  actor.deleteEmbeddedDocuments = async () => { throw new Error("blocked"); };
  await assert.rejects(run(sell(1)), /unchanged/);
  assert.equal(actor.items.size, 1);
  assert.equal(copper(actor.system.coins), 162);
});

test("Foundry 14 batches the currency and inventory operations together", async () => {
  const { run, runtime, buy, sell, actor } = fixture();
  const ops = [];
  runtime.modifyBatch = async ([wallet, op]) => {
    assert.equal(wallet.documentName, "Actor");
    assert.equal(wallet.updates[0]._id, actor.id);
    assert.equal(op.parent, actor);
    assert.equal(op.documentName, "Item");
    ops.push(op.action);
    await actor.update(wallet.updates[0]);
    await actor[op.action + "EmbeddedDocuments"]("Item", op.data ?? op.ids ?? op.updates);
  };
  await run(buy(2));
  await run(sell(1));
  await run(sell(1));
  assert.deepEqual(ops, ["create", "update", "delete"]);
  assert.equal(copper(actor.system.coins), 242);
});

test("private, server-attributed requests are serialized and a duplicated message spends only once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { game, runtime, gm, actor, user, buy } = fixture();
  const handlers = createRequests(game, runtime);
  const outcomes = [];
  const pending = id => ({
    id, timestamp: Date.now(), whisper: [user.id, gm.id], author: user,
    flags: { [MODULE]: { id, gm: gm.id, status: "pending", request: buy(2) } },
    async update(data) { outcomes.push(data["flags.mk-vendor.status"]); },
  });
  const a = pending("one");
  const b = pending("two");
  assert.equal(handlers.created(a, {}, "impostor"), undefined);
  assert.equal(handlers.created({ ...a, whisper: [] }, {}, user.id), undefined);
  t.mock.method(console, "warn", () => {});
  await Promise.all([a, a, b].map(message => handlers.created(message, {}, user.id)));
  assert.deepEqual(outcomes, ["complete", "failed"]);
  assert.equal(copper(actor.system.coins), 142);
  assert.equal(actor.items.size, 1);
});

test("a player waits for the selected GM’s receipt and can only submit with an active GM", async () => {
  const { game, runtime, gm, user, buy } = fixture();
  game.user = user;
  const handlers = createRequests(game, runtime);
  runtime.send = async data => {
    assert.deepEqual(data.whisper, [user.id, gm.id]);
    const message = { author: user, flags: data.flags };
    Object.assign(data.flags[MODULE], { status: "complete", result: "forged" });
    handlers.updated(message, {}, {}, user.id);
    data.flags[MODULE].result = "paid";
    handlers.updated(message, {}, {}, gm.id);
    return message;
  };
  assert.equal(await handlers.submit(buy()), "paid");
  game.users.activeGM = null;
  await assert.rejects(handlers.submit(buy()), /active GM/);
});

test("shop rendering escapes names, hides management from players and filters by type and name", () => {
  const { vendor, actor, offers, shop } = fixture();
  vendor.name = "<script>unsafe</script>";
  const markup = frame({ vendor, vendors: [vendor], actor, players: [actor], saved: { npc: shop },
    mode: "buy", gm: false, draft: shop, items: [], packs: [] });
  assert.doesNotMatch(markup, /<script>|Manage|data-do="new"/);
  assert.match(markup, /&lt;script&gt;/);
  const rows = visible(offers(), "BAG", "Basic");
  assert.equal(rows.length, 1);
  assert.equal(visible(rows, "", "Armor").length, 0);
  assert.match(list(rows, "manage", shop), /name="included" checked/);
  assert.match(totals(rows[0], "buy", actor, 2, true, true), /Buy for 2 gp/);
  assert.doesNotMatch(totals(rows[0], "buy", actor, 4, true, true), /data-do="trade"/);
});

function windowFixture(t, game, confirm) {
  const original = globalThis.foundry;
  t.after(() => {
    if (original === undefined) delete globalThis.foundry;
    else globalThis.foundry = original;
  });
  let app;
  class ApplicationV2 {
    constructor() { app = this; }
    async render(options) { this.markup = await this._renderHTML({}, options); }
    async close(options) { this.closed = options; return this; }
  }
  globalThis.foundry = { applications: { api: { ApplicationV2, DialogV2: { confirm } } } };
  const ui = createVendorUI(game, {});
  return { app, ui };
}

test("the bulk dialog changes only shown rows, handles cancel and reset, and never saves directly", async t => {
  const { game, items, shop } = fixture();
  const { app, ui } = windowFixture(t, game);
  await ui.open("npc", "manage");
  app.shown = [{ item: items[1] }];
  const original = structuredClone(app.draft);
  let draws = 0;
  app.drawList = () => { draws++; };
  const dialog = foundry.applications.api.DialogV2;
  dialog.prompt = async () => false;
  await app.action("bulk");
  assert.equal(app.dirty, false);
  const fields = {
    stock: { value: "", validity: { badInput: false } }, price: { value: "", validity: { badInput: false } },
    unlimited: { checked: false }, resetPrice: { checked: false }, trade: { value: "" },
  };
  dialog.prompt = async options => options.ok.callback({}, { form: { elements: fields } });
  await app.action("bulk");
  assert.equal(draws, 0);
  assert.deepEqual(app.draft, original);
  fields.stock = { value: "0", valueAsNumber: 0 };
  fields.price = { value: "12", valueAsNumber: 12 };
  fields.trade.value = "exclude";
  await app.action("bulk");
  assert.equal(app.dirty, true);
  assert.deepEqual(app.draft.sources[0], { pack: packId, excluded: ["lot"], prices: { lot: 12 }, quantities: { lot: 0 } });
  fields.unlimited.checked = fields.resetPrice.checked = true;
  fields.trade.value = "include";
  await app.action("bulk");
  assert.equal(draws, 2);
  assert.deepEqual(app.draft, original);
  assert.deepEqual(game.settings.get(MODULE, "shops").npc, shop);
  dialog.prompt = () => assert.fail("Cannot bulk edit an empty list or in Buy");
  app.shown = [];
  await app.action("bulk");
  app.mode = "buy";
  app.shown = [{ item: items[0] }];
  await app.action("bulk");
});

test("closing Manage keeps a cancelled draft and does not prompt again after discard", async t => {
  const { game } = fixture();
  const answers = [false, true];
  const { app, ui } = windowFixture(t, game, () => answers.shift());
  await ui.open("npc", "manage");
  app.input({ name: "open", tagName: "INPUT", checked: false, closest: () => null });
  const options = { animate: false };
  await app.close(options);
  assert.equal(app.closed, undefined);
  assert.equal(app.dirty, true);
  assert.equal(app.draft.open, false);
  await app.close(options);
  assert.equal(app.closed, options);
  assert.equal(app.dirty, false);
  await ui.open("npc", "manage");
  assert.equal(app.draft.open, true);
  await app.close({});
  assert.deepEqual(app.closed, {});
});

test("automatic refresh reuses complete packs only; manual refresh and checkout read fresh documents", async t => {
  const { game, user, pack, items, run, buy } = fixture();
  let reads = 0;
  pack.getDocuments = async () => { reads++; return [...items]; };
  const { app, ui } = windowFixture(t, game);
  await ui.open("npc", "buy");
  const refresh = () => app.render({ reuseCatalogue: true });
  await refresh();
  assert.equal(reads, 1);
  await run(buy());
  assert.equal(reads, 2);
  await app.action("refresh");
  assert.equal(reads, 3);
  items.push(item("new"));
  ui.packChanged(pack);
  await refresh();
  assert.equal(reads, 4);
  assert.ok(app.items.some(entry => entry.id === "new"));
  game.user = user;
  pack.testUserPermission = who => who.isGM;
  await refresh();
  assert.equal(app.complete, false);
  assert.deepEqual(app.items, []);
  pack.testUserPermission = () => true;
  await refresh();
  assert.equal(reads, 5);
  assert.equal(app.complete, true);
});

test("the release contains a root manifest, all runtime files and a stable update URL", () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "mk-vendor-test-"));
  try {
    const { manifest, names } = buildVendor(output);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, "module.json"))), manifest);
    assert.equal(manifest.id, MODULE);
    assert.equal(manifest.relationships?.systems, undefined);
    assert.ok(names.includes("module.json"));
    assert.ok(names.includes("scripts/writes.js"));
    for (const asset of [...manifest.esmodules, ...manifest.styles]) assert.ok(names.includes(asset));
    assert.ok(names.every(name => /^(?:module\.json|README\.md|scripts\/.+\.js|styles\/.+\.css)$/.test(name)));
    assert.equal(manifest.manifest, manifest.url + "/releases/latest/download/module.json");
    assert.equal(manifest.download, manifest.url + "/releases/download/v" + manifest.version + "/mk-vendor.zip");
    assert.throws(() => buildVendor(output, "v0.0.0-wrong"), /tag must match/);
  } finally { fs.rmSync(output, { recursive: true, force: true }); }
});

test("players double-click a linked or synthetic token to trade without sheet privileges, while GMs retain the sheet", () => {
  const { game, user, gm, shop } = fixture();
  game.user = user;
  game.activeTool = "select";
  const opened = [];
  let sheets = 0;
  let stopped = 0;
  const manager = {
    permissions: { clickLeft2: who => !!who.isGM },
    callbacks: { clickLeft2() { sheets++; return this.document.actorId; } },
  };
  const token = {
    document: { actorId: "npc", actorLink: false }, actor: { id: "synthetic" },
    layer: { active: true }, mouseInteractionManager: manager, visible: true,
  };
  const open = (...args) => opened.push(args);
  const event = { stopPropagation: () => stopped++ };
  const click = () => {
    if (manager.permissions.clickLeft2.call(token, game.user, event)) return manager.callbacks.clickLeft2.call(token, event);
    return false;
  };
  bindToken(game, token, open);
  bindToken(game, token, open);
  assert.equal(click(), true);
  token.document.actorLink = true;
  assert.equal(click(), true);
  assert.deepEqual(opened, [["npc", "buy"], ["npc", "buy"]]);
  assert.equal(stopped, 2);
  assert.equal(sheets, 0);
  game.user = gm;
  assert.equal(click(), "npc");
  assert.equal(sheets, 1);
  game.user = user;
  shop.open = false;
  assert.equal(click(), false);
  shop.open = true;
  for (const [object, key, value] of [[token, "visible", false], [token.document, "hidden", true],
    [token.document, "isSecret", true], [token, "isPreview", true], [token.layer, "active", false],
    [game, "activeTool", "target"], [token.document, "actorId", "pc"]]) {
    const initial = object[key];
    object[key] = value;
    assert.equal(click(), false, key);
    object[key] = initial;
  }
  assert.equal(opened.length, 2);
});

test("interaction hooks cover redraws and an Actors directory double click once without suppressing ordinary entries", async t => {
  const { game, user, shop } = fixture();
  game.user = user;
  const hooks = {};
  const old = globalThis.Hooks;
  globalThis.Hooks = { on: (name, fn) => { hooks[name] = fn; } };
  t.after(() => { globalThis.Hooks = old; });
  const visits = [];
  const open = id => visits.push(id);
  registerInteractions(game, open);
  const token = { document: { actorId: "npc" }, layer: { active: true } };
  hooks.drawToken(token);
  token.mouseInteractionManager = { permissions: { clickLeft2: false }, callbacks: {} };
  await Promise.resolve();
  assert.equal(token.mouseInteractionManager.permissions.clickLeft2(), true);
  token.mouseInteractionManager.callbacks.clickLeft2({ stopPropagation() {} });
  token.mouseInteractionManager = { permissions: {}, callbacks: {} };
  hooks.canvasReady({ tokens: { placeables: [token] } });
  token.mouseInteractionManager.callbacks.clickLeft2({ stopPropagation() {} });
  const listeners = [];
  const root = { addEventListener(name, callback) { listeners.push(callback); } };
  bindDirectory(game, root, open);
  bindDirectory(game, root, open);
  assert.equal(listeners.length, 1);
  const row = { dataset: { entryId: "npc" } };
  let prevented = 0;
  const fire = detail => listeners[0]({ target: { closest: () => ({ closest: () => row }) }, detail,
    preventDefault: () => prevented++, stopImmediatePropagation() {} });
  fire(1);
  fire(2);
  row.dataset.entryId = "pc";
  fire(1);
  row.dataset.entryId = "npc";
  shop.open = false;
  fire(1);
  assert.equal(prevented, 2);
  assert.deepEqual(visits, ["npc", "npc", "npc"]);
});

function otherSystem(system, wallet, itemSystem) {
  const f = fixture();
  f.game.system = { id: system };
  f.game.documentTypes.Actor = ["character", "npc"];
  f.actor.type = "character";
  f.actor.system = wallet;
  f.vendor.type = "npc";
  f.items[0].type = "equipment";
  f.items[0].system = itemSystem;
  f.items[0].toObject = () => ({ name: f.items[0].name, type: "equipment", system: structuredClone(itemSystem) });
  return f;
}

test("multiple denominations and value/denomination prices work with other systems’ actor and item types", async () => {
  const { buy, sell, run, actor, game } = otherSystem("dnd5e", { currency: { pp: 1, gp: 0, ep: 0, sp: 4, cp: 2 } },
    { price: { value: 1.5, denomination: "gp" }, quantity: 1, equipped: true });
  assert.equal(vendorTypes(systemRules(game))[0], "npc");
  assert.equal(buy(2).amount, 300);
  await run(buy(2));
  assert.equal(copper(actor.system.currency), 742);
  assert.equal(actor.items.contents[0].system.equipped, false);
  assert.equal(actor.items.contents[0].system.stashed, undefined);
  await run(sell(1));
  assert.equal(copper(actor.system.currency), 817);
  assert.equal(actor.items.contents[0].system.quantity, 1);
  actor.system.currency = { gp: 2 };
  await run(buy(1));
  assert.equal(copper(actor.system.currency), 50);
});

test("a single native currency, nested quantity and custom compendium need no system-specific support", async () => {
  const f = otherSystem("stars", { credits: 200 }, { price: 25, quantity: { value: 1, limit: 50 } });
  const { buy, sell, actor, run, game } = f;
  game.documentTypes.Actor = ["traveler", "trader"];
  actor.type = "traveler";
  f.vendor.type = "trader";
  const packs = new Map([["core.actors", { documentName: "Actor" }], ["world.trade", f.pack]]);
  assert.equal(defaultShop(packs).sources[0].pack, "world.trade");
  await assert.rejects(run({ ...buy(), account: "system.other" }), /settings changed/);
  assert.match(await run(buy(4)), /100 credits/);
  assert.equal(actor.system.credits, 100);
  await run(sell(2));
  assert.equal(actor.system.credits, 126);
  assert.deepEqual(actor.items.contents[0].system.quantity, { value: 2, limit: 50 });
  assert.equal(actor.system.coins, undefined);
});

test("world mappings control nonstandard fields, enforce valid paths and refund the original account", async () => {
  const { actor, settings, run, buy, sell, game } = otherSystem("trade", { sheet: { cash: 100 } },
    { market: { value: 20 }, stock: { size: 2 } });
  Object.assign(settings, { wallet: "system.sheet.cash", price: "market.value", quantity: "system.stock.size", unit: "marks" });
  assert.match(await run(buy(3)), /60 marks/);
  assert.equal(actor.system.sheet.cash, 40);
  await run(sell(1));
  assert.equal(actor.items.contents[0].system.stock.size, 2);
  assert.equal(actor.system.sheet.cash, 50);
  actor.createEmbeddedDocuments = async () => [];
  await assert.rejects(run(buy()), /unchanged/);
  assert.equal(actor.system.sheet.cash, 50);
  settings.wallet = "system.sheet.missing";
  assert.equal(purse(actor, systemRules(game)).balance, null);
  settings.wallet = "system.__proto__.cash";
  assert.throws(() => buy(), /field paths/);
});

test("the separate purse handles systems with no currency or stacking without introducing native fields", async () => {
  const { actor, game, user, gm, run, buy, sell } = otherSystem("plain", { notes: "kept" }, { cost: 5 });
  game.documentTypes.Actor = ["character"];
  game.actors.get("npc").type = "character";
  assert.deepEqual(vendorTypes(systemRules(game)), ["character"]);
  assert.throws(() => buy(), /need/);
  game.user = user;
  await assert.rejects(setPurse(game, actor, 30), /vendor purse/);
  game.user = gm;
  await setPurse(game, actor, 30);
  assert.throws(() => buy(2), /non-stacking/);
  await run(buy());
  assert.deepEqual(actor.items.contents[0].system, { cost: 5 });
  assert.equal(actor.flags[MODULE].balance, 25);
  await run(sell(1));
  assert.equal(actor.items.size, 0);
  assert.equal(actor.flags[MODULE].balance, 28);
  assert.deepEqual(actor.system, { notes: "kept" });
});
