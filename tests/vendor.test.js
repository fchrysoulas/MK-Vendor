import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildVendor } from "../tools/build.mjs";
import {
  defaultShop, gear, offer, quote, resale, stock, validateShop,
} from "../scripts/model.js";
import { MODULE, change, copper, money, purse, setPurse, systemRules, vendorTypes } from "../scripts/system.js";
import { bindDirectory, bindToken, registerInteractions } from "../scripts/interaction.js";
import { checkout, saveShop, tradeRequest } from "../scripts/trade.js";
import { createRequests } from "../scripts/requests.js";
import { frame, list, totals, visible } from "../scripts/view.js";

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
  const shop = { ...defaultShop(packs), open: true };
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
  assert.equal(defaultShop(new Map([["world.gear", entry], [packId, entry]]), game.system.id).pack, packId);
  assert.equal(defaultShop(new Map([["shadowdark.gear", entry]]), game.system.id).pack, "shadowdark.gear");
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

test("the release contains a root manifest, all runtime files and a stable update URL", () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "mk-vendor-test-"));
  try {
    const { manifest, names } = buildVendor(output);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, "module.json"))), manifest);
    assert.equal(manifest.id, MODULE);
    assert.equal(manifest.relationships?.systems, undefined);
    assert.ok(names.includes("module.json"));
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
  assert.equal(defaultShop(packs).pack, "world.trade");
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
