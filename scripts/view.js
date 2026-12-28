import { itemInfo, itemPrice, money, purse } from "./system.js";
import { MAX_LOTS, activeSources, itemPack, lotSize, offer, quote } from "./model.js";
import { escapeHTML as html } from "./requests.js";

const format = (amount, unit) => html(money(amount, unit));
const icon = name => `<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
const option = (value, label, selected) =>
  `<option value="${html(value)}" ${value === selected ? "selected" : ""}>${html(label)}</option>`;
const button = (action, text, extra = "") => `<button type="button" data-do="${action}" ${extra}>${text}</button>`;
const image = doc => `<img alt="" src="${html(doc.img || "icons/svg/item-bag.svg")}">`;
const name = row => row.owned?.name ?? row.item.name;
const lotLabel = row => {
  const lot = lotSize(row.item);
  return lot === null ? "Invalid lot" : lot > 1 ? `Lot of ${lot}` : "Each";
};
export const rowId = row => row.owned?.id ?? row.item.uuid;

export function sourceLabels(loaded) {
  const titles = new Map();
  for (const pack of loaded.values()) titles.set(pack.title, (titles.get(pack.title) ?? 0) + 1);
  return new Map([...loaded].map(([id, pack]) => [id, !pack.title ? id
    : titles.get(pack.title) > 1 ? pack.title + " · " + id : pack.title]));
}

export function addOptions(packs, draft) {
  const selected = new Set(activeSources(draft).map(s => s.pack));
  const available = packs.filter(p => !selected.has(p.collection));
  return option("", available.length ? "+ Add compendium…" : "No more compendiums", "")
    + available.map(p => option(p.collection, p.title + " · " + p.collection)).join("");
}

export function sourcePanel(draft, items, labels, selected) {
  const sources = activeSources(draft);
  const counts = new Map(sources.map(s => [s.pack, { total: 0, included: 0, excluded: new Set(s.excluded) }]));
  for (const item of items) {
    const count = counts.get(itemPack(item));
    if (!count) continue;
    count.total++;
    if (!count.excluded.has(item.id)) count.included++;
  }
  const all = button("filter", `${icon("layer-group")} All items`, `data-id="" aria-pressed="${!selected}"`);
  return all + sources.map(({ pack }) => {
    const { total, included } = counts.get(pack);
    const label = html(labels.get(pack) ?? pack);
    const status = labels.has(pack) ? `${included} of ${total} included` : "Unavailable";
    return `<div class="mv-pack">
      ${button("filter", `<span>${label}<small>${status}</small></span>`,
        `data-id="${html(pack)}" title="${html(pack)}" aria-pressed="${selected === pack}"`)}
      ${button("remove", icon("xmark"), `data-id="${html(pack)}" title="Remove ${label}" aria-label="Remove ${label}"`)}
    </div>`;
  }).join("");
}

export function frame({ vendors, vendor, players, actor, saved, mode, gm, draft, packs, items, labels = new Map(), loadError,
  account = purse(actor), buyFilters = {} }) {
  const manage = gm && mode === "manage";
  const add = gm ? button("new", `${icon("plus")} New NPC`) : "";
  if (!vendor) return `<div class="mv-empty">${icon("store")}<h2>Vendor stalls</h2>
    <p>${gm ? "Create an NPC to set up your first shop." : "There are no open shops."}</p>${add}</div>`;
  const { unit, balance } = account;
  const coins = unit === "cp";
  const funds = draft.funds;
  const fundsHint = coins ? "Enter copper or coins such as 12 gp 5 sp. Leave blank for unlimited funds."
    : "Enter a whole amount. Leave blank for unlimited funds.";
  const vendorBalance = gm && !manage
    ? `<strong class="mv-vendor-balance">Vendor funds · ${funds === undefined ? "Unlimited" : format(funds, unit)}</strong>` : "";
  const tabs = [["buy", "bag-shopping", "Buy"], ["sell", "coins", "Sell"]];
  if (gm) tabs.push(["manage", "sliders", "Manage"]);
  const chooser = vendors.map(npc => option(npc.id, npc.name + (gm && !saved[npc.id]?.open
    ? saved[npc.id] ? " · Closed" : " · Set up" : ""), vendor.id)).join("");
  const types = [...new Set(items.map(item => item.type))].sort();
  return `<header class="mv-head">
    ${image(vendor)}
    <label>Vendor<select name="vendor">${chooser}</select></label>
    ${manage ? `<label class="mv-cash" title="${fundsHint}">Vendor funds (${html(unit)})
      <input type="text" name="funds" placeholder="Unlimited" autocomplete="off" maxlength="80"
        value="${funds === undefined ? "" : coins ? format(funds, unit) : html(funds)}"></label>${add}`
      : `<label>Character<select name="actor">${players.map(pc => option(pc.id, pc.name, actor?.id)).join("")
      || option("", "No owned characters")}</select></label>
      <div class="mv-funds">${account.separate ? "Trade purse" : "Purse"}<strong>${icon("coins")} ${balance === null ? "—" : format(balance, unit)}</strong></div>${gm && actor && account.separate ? button("purse", "Set purse") : ""}`}
    </header>
    <nav>${tabs.map(([key, symbol, label]) => button(key, `${icon(symbol)} ${label}`, `aria-pressed="${mode === key}"`)).join("")}
    <span>${vendorBalance}${manage ? "Shop settings" : draft.open ? `Buys back at ${draft.buyback}%` : "Closed"}</span>
    ${button("refresh", icon("rotate-right"), 'title="Refresh shop" aria-label="Refresh shop"')}</nav>
    ${manage ? `<div class="mv-settings">
      <label>Item compendiums<select name="pack">${addOptions(packs, draft)}</select></label>
      <label>Adjustment %<input name="margin" type="number" step="1" min="-99" max="10000" value="${draft.margin}"></label>
      <label>Buyback %<input name="buyback" type="number" step="1" min="0" max="100" value="${draft.buyback}"></label>
      <label class="mv-check"><input name="open" type="checkbox" ${draft.open ? "checked" : ""}> Open to players</label>
    </div>` : ""}
    ${loadError ? `<p class="mv-warning">${html(loadError)}</p>` : ""}
    <div class="mv-tools">
      <input type="search" name="search" aria-label="Search gear" placeholder="Search gear…" autocomplete="off">
      ${!manage && labels.size > 1 ? `<select name="source" aria-label="Compendium">
        <option value="">All compendiums</option>${[...labels].map(([id, title]) => option(id, title)).join("")}</select>` : ""}
      <select name="category" aria-label="Gear type"><option value="">All types</option>${types.map(t => option(t, t)).join("")}</select>
      ${mode === "buy" ? `<label class="mv-check" title="At least one complete lot on the shelf">
        <input type="checkbox" name="inStock" ${buyFilters.inStock ? "checked" : ""}> In stock</label>
        <label class="mv-check" title="One lot costs no more than the character’s balance">
        <input type="checkbox" name="affordable" ${balance === null ? "disabled" : buyFilters.affordable ? "checked" : ""}> Affordable</label>` : ""}
      ${manage ? button("include", "Include shown") + button("exclude", "Exclude shown")
        + button("bulk", `${icon("pen-to-square")} Bulk edit`, 'title="Edit stock, base price and trade availability for shown items"') : ""}
      <small data-count aria-live="polite"></small>
    </div>
    <div class="mv-body ${manage ? "mv-manage" : ""}">
      ${manage ? '<aside class="mv-sources" aria-label="Selected compendiums"></aside>' : ""}
      <section class="mv-list" aria-label="Gear"></section>
      ${manage ? "" : '<aside class="mv-detail"></aside>'}
    </div>
    ${manage ? `<footer><small>Leave vendor funds or stock blank for unlimited. ${coins ? "Enter funds in cp or as 12 gp 5 sp." : "Use whole amounts."}
      Stock counts individual items. Enter 0 for sold out.</small>${button("save", "Save vendor", 'class="mv-primary"')}</footer>` : ""}`;
}

export function visible(rows, search, type, pack, { inStock, affordable, balance } = {}) {
  const query = search.trim().toLowerCase();
  return rows.filter(row => (!pack || itemPack(row.item) === pack)
    && (!type || type === row.item.type) && name(row).toLowerCase().includes(query)
    && (!inStock || (row.lot > 0 && (row.inStock === undefined || row.inStock >= row.lot)))
    && (!affordable || (Number.isSafeInteger(balance) && row.buy > 0 && row.buy <= balance)));
}

export function bulkEditor(count, packCount, unit) {
  return `<div class="mv-bulk">
    <p>Editing <strong>${count} shown ${count === 1 ? "item" : "items"}</strong> in
      ${packCount} ${packCount === 1 ? "compendium" : "compendiums"}. Blank fields keep their current values.</p>
    <label>Stock (units)<input type="number" step="1" min="0" name="stock" placeholder="Keep current"></label>
    <label><input type="checkbox" name="unlimited"> Unlimited stock</label>
    <label>Base price per lot (${html(unit)})<input type="number" step="1" min="1" name="price" placeholder="Keep current"></label>
    <label><input type="checkbox" name="resetPrice"> Use compendium prices</label>
    <label>Trade<select name="trade"><option value="">Keep current</option>
      <option value="include">Include</option><option value="exclude">Exclude</option></select></label>
    <p>Review your changes in Manage, then click <strong>Save vendor</strong> to publish them.</p>
  </div>`;
}

export function pricePreview(item, draft, rules, unit) {
  try {
    const row = offer(item, draft, rules);
    return `${format(row.buy, unit)}<small>${row.sell === null ? "—" : format(row.sell, unit)}</small>`;
  } catch { return "Check price"; }
}

export function list(rows, mode, draft, selected, rules = {}, unit = "cp", labels = new Map()) {
  const manage = mode === "manage";
  if (manage && !activeSources(draft).length) return '<div class="mv-empty">Add an Item compendium to stock this vendor.</div>';
  if (!rows.length) return `<div class="mv-empty">${icon("box-open")}
    <p>${mode === "sell" ? "No matching gear to sell. Check your filters, unequip the item and carry a complete lot." : "No matching gear."}</p></div>`;
  const head = manage ? `<div class="mv-line mv-labels"><span>Trade</span><span>Gear</span><span>Stock</span><span>Base (${html(unit)})</span><span>Buy / Sell</span></div>` : "";
  const sources = new Map(activeSources(draft).map(s => [s.pack, { ...s, excluded: new Set(s.excluded) }]));
  return head + rows.map(row => {
    const item = row.item;
    const pack = itemPack(item);
    const origin = labels.size > 1 ? " · " + html(labels.get(pack)) : "";
    const label = `<span class="mv-item">${image(row.owned ?? item)}<span>${html(name(row))}
      <small>${html(item.type)} · ${lotLabel(row)}${row.owned ? ` · ${row.count} owned` : ""}${origin}</small></span></span>`;
    if (manage) {
      const source = sources.get(pack);
      const included = !source.excluded.has(item.id);
      return `<div class="mv-line" data-id="${html(item.uuid)}">
        <input type="checkbox" aria-label="Trade ${html(item.name)}${origin}" name="included" ${included ? "checked" : ""}>${label}
        <input type="number" min="0" step="1" name="stock" aria-label="Stock for ${html(item.name)}${origin}"
          title="Units in stock. Leave blank for unlimited." placeholder="∞" value="${source.quantities?.[item.id] ?? ""}">
        <input type="number" min="1" step="1" name="price" aria-label="Base price for ${html(item.name)}${origin}"
          placeholder="${itemPrice(item, rules) || "Ask GM"}" value="${source.prices[item.id] ?? ""}">
        <span class="mv-price">${pricePreview(item, draft, rules, unit)}</span></div>`;
    }
    const remaining = mode === "buy" && row.inStock !== undefined
      ? `<small class="mv-stock">${row.inStock ? row.inStock + " left" : "Sold out"}</small>` : "";
    return button("select", `${label}<span class="mv-price">${format(row[mode], unit)}${remaining}</span>`,
      `data-id="${html(rowId(row))}" aria-pressed="${rowId(row) === selected}"`);
  }).join("");
}

export function detail(row, mode, unit) {
  if (!row) return '<div class="mv-empty">Select gear to review a trade.</div>';
  const item = row.owned ?? row.item;
  const header = `<div class="mv-art">${image(item)}</div>
    <h2>${html(name(row))}</h2><small>${html(item.type)} · ${lotLabel(row)} · ${format(row[mode], unit)}</small>
    ${button("inspect", `${icon("magnifying-glass")} Inspect item`)}`;
  if (row.lot === null) return `${header}<p class="mv-warning">Ask the GM to check the lot size.</p>`;
  const limited = mode === "buy" && row.inStock !== undefined;
  const available = limited ? Math.floor(row.inStock / row.lot) : row.available;
  const max = row.stackable ? Math.min(available ?? MAX_LOTS, MAX_LOTS) : 1;
  if (limited && !available) {
    const reason = row.inStock ? `${row.inStock} left. A full lot requires ${row.lot}.` : "Sold out";
    return `${header}<p class="mv-warning">${reason}</p>`;
  }
  const supply = mode === "buy" ? `<small>${limited ? row.inStock + " in stock" : "Unlimited stock"}</small>` : "";
  return `${header}${supply}
    <div class="mv-qty">${button("minus", "−", 'aria-label="Decrease quantity"')}
      <input type="number" name="lots" aria-label="Number of lots" min="1" max="${max}" value="1" step="1">
      ${button("plus", "+", 'aria-label="Increase quantity"')}</div>
    <div class="mv-totals" aria-live="polite"></div>`;
}

// Parse into an inert template, not the live sheet. Only escaped text goes
// into the dialog: never run embedded rolls, links, scripts or form controls.
function publicText(value) {
  if (!/[<&]/u.test(value)) return value.trim();
  const template = document.createElement("template");
  template.innerHTML = value;
  const fragment = template.content;
  for (const element of fragment.querySelectorAll("script, style, .secret, secret-block, [hidden], [data-visibility=gm], [data-visibility=owner]")) {
    element.remove();
  }
  for (const element of fragment.querySelectorAll("br, p, li, div, tr, h1, h2, h3, h4")) element.after("\n");
  return fragment.textContent.trim().replace(/\n{3,}/gu, "\n\n");
}

export function inspection(row, unit, source) {
  const item = row.owned ?? row.item;
  const { description, facts } = itemInfo(item, row.rules);
  const quantity = row.owned ? ["Owned", row.count] : ["In stock", row.inStock ?? "Unlimited"];
  const price = row.owned ? ["Sell", money(row.sell, unit)] : ["Buy", money(row.buy, unit)];
  const fields = [price, quantity, ...facts];
  return `<article class="mv-inspection">
    <header>${image(item)}<div><h2>${html(item.name)}</h2>
      <p>${html(item.type)} · ${lotLabel(row)}</p><small>${html(source)}</small></div></header>
    <dl>${fields.map(([key, value]) => `<dt>${html(key)}</dt><dd>${html(value)}</dd>`).join("")}</dl>
    <div class="mv-description">${html(publicText(description) || "No description available.")}</div>
  </article>`;
}

export function totals(row, mode, actor, lots, open, online) {
  try {
    if (!open) throw new Error("Open this shop in Manage to trade.");
    if (!actor) throw new Error("Select a character you own.");
    if (!online) throw new Error("An active GM is needed to trade.");
    if (row[mode] === null) throw new Error("Ask the GM to set a price for this gear.");
    const { balance, unit } = purse(actor, row.rules);
    const { quantity, amount, after } = quote(row, mode, lots, balance, unit);
    return `<p>Items <strong>${quantity}</strong></p><p>Purse after trade <strong>${format(after, unit)}</strong></p>
      ${button("trade", `${mode === "buy" ? "Buy" : "Sell"} for ${format(amount, unit)}`, 'class="mv-primary"')}`;
  } catch (error) {
    return `<p class="mv-warning">${html(error.message)}</p>`;
  }
}
