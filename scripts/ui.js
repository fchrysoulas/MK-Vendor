import { canTrade, isNPC, parseVendorFunds, purse, systemRules, vendorTypes } from "./system.js";
import { activeSources, bulkEdit, defaultShop, gear, itemPack, normalizeShop, resale, setIncluded, setQuantity, setSource, stock, validateShop } from "./model.js";
import { canReuseCatalogue, catalogue, inspectOffer, shops, tradeRequest } from "./trade.js";
import { escapeHTML as html } from "./requests.js";
import { addOptions, bulkEditor, detail, frame, inspection, list, pricePreview, rowId, sourceLabels, sourcePanel, totals, visible } from "./view.js";

const alphabetical = (a, b) => a.name.localeCompare(b.name);
const notify = error => {
  console.error("MK Vendor", error);
  ui.notifications.error(error.message);
};

function bulkValues(fields) {
  const changes = {};
  for (const [key, reset] of [["stock", "unlimited"], ["price", "resetPrice"]]) {
    if (fields[reset].checked) changes[key] = null;
    else if (fields[key].value !== "" || fields[key].validity.badInput) changes[key] = fields[key].valueAsNumber;
  }
  if (fields.trade.value) changes.included = fields.trade.value === "include";
  return changes;
}

export function createVendorUI(game, requests) {
  const { ApplicationV2, DialogV2 } = foundry.applications.api;
  class VendorWindow extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: "mk-vendor", classes: ["mk-vendor"],
      window: { title: "MK Vendor", icon: "fa-solid fa-store", resizable: true },
      position: { width: 800, height: 660 },
    };

    mode = "buy";
    vendorId = null;
    actorId = null;
    selected = null;
    buyFilters = {};
    dirty = false;
    busy = false;

    async open(vendorId, mode) {
      if (this.busy || !await this.discard()) return;
      this.vendorId = vendorId;
      this.buyFilters = {};
      this.mode = mode ?? "buy";
      this.selected = null;
      await this.render({ force: true });
      if (this.minimized) await this.maximize();
      this.bringToFront?.();
    }

    async discard() {
      if (!this.dirty) return true;
      return DialogV2.confirm({ window: { title: "MK Vendor" }, content: "<p>Discard unsaved vendor changes?</p>", rejectClose: false });
    }

    async close(options) {
      if (this.dirty && (this.busy || !await this.discard())) return this;
      this.dirty = false;
      return super.close(options);
    }

    async _renderHTML(_context, { reuseCatalogue = false } = {}) {
      const gm = game.user.isGM;
      const saved = shops(game);
      this.rules = systemRules(game);
      const vendors = game.actors.contents.filter(a => isNPC(a, this.rules) && (gm || saved[a.id]?.open))
        .sort((a, b) => Number(!!saved[b.id]) - Number(!!saved[a.id]) || alphabetical(a, b));
      const vendor = vendors.find(v => v.id === this.vendorId) ?? vendors[0];
      this.vendorId = vendor?.id;
      if (!gm && this.mode === "manage") this.mode = "buy";
      if (gm && !saved[this.vendorId]) this.mode = "manage";
      this.previous = JSON.stringify(saved[this.vendorId]);
      this.draft = normalizeShop(structuredClone(saved[this.vendorId] ?? defaultShop(game.packs, this.rules.system)));
      this.filter = "";
      this.dirty = false;
      const players = game.actors.contents.filter(a => a.id !== this.vendorId
        && canTrade(a, game.user, this.rules, saved)).sort(alphabetical);
      this.actor = players.find(a => a.id === (this.actorId ?? game.user.character?.id)) ?? players[0];
      this.actorId = this.actor?.id;
      this.account = purse(this.actor, this.rules);
      this.optionsForStock = gm ? game.packs.contents.filter(p => p.documentName === "Item" && p.visible)
        .sort((a, b) => (a.title ?? a.collection).localeCompare(b.title ?? b.collection)) : [];
      if (!vendor || !reuseCatalogue || !this.complete || !canReuseCatalogue(game, this.draft, this.loaded)) {
        const data = vendor ? await catalogue(game, this.draft, game.user, this.rules)
          : { items: [], packs: new Map(), complete: true };
        this.items = data.items;
        this.loaded = data.packs;
        this.complete = data.complete;
      }
      this.labels = sourceLabels(this.loaded);
      const loadError = this.mode !== "manage" && !this.complete
        ? "Some compendiums are unavailable. Ask the GM to check Observer access." : "";
      return frame({ gm, vendor, vendors, saved, actor: this.actor, players, mode: this.mode,
        packs: this.optionsForStock, items: this.items, labels: this.labels, draft: this.draft, loadError,
        account: this.account, buyFilters: this.buyFilters });
    }

    _replaceHTML(result, content) {
      const root = document.createElement("div");
      root.className = "mv";
      root.innerHTML = result;
      content.replaceChildren(root);
      this.root = root;
      root.addEventListener("input", event => this.input(event.target));
      root.addEventListener("change", event => {
        if (event.target.tagName === "SELECT") void this.perform(() => this.select(event.target));
      });
      root.addEventListener("click", event => {
        const button = event.target.closest("button[data-do]");
        if (button) void this.perform(() => this.action(button.dataset.do, button.dataset.id));
      });
      if (this.vendorId) this.drawList();
    }

    find(selector) { return this.root.querySelector(selector); }

    // Stock updates arrive on every open shop. Keep the current filters and
    // selection, and re-check the requested quantity against the new balance.
    async reloadStock({ keepQuantity = true, reuseCatalogue = true } = {}) {
      if (!this.vendorId || !this.root) return this.render({ force: true });
      const { vendorId, mode, selected, filter } = this;
      const search = this.find('[name="search"]').value;
      const category = this.find('[name="category"]').value;
      const source = this.find('[name="source"]')?.value;
      const quantity = this.find('[name="lots"]')?.value;
      const offset = this.find(".mv-list").scrollTop;
      const sidebar = this.find(".mv-sources")?.scrollTop;
      await this.render({ force: true, reuseCatalogue });
      if (this.vendorId !== vendorId || this.mode !== mode || !this.rendered) return;
      this.find('[name="search"]').value = search;
      this.find('[name="category"]').value = category;
      const picker = this.find('[name="source"]');
      if (picker && source && this.labels.has(source)) picker.value = source;
      if (filter && activeSources(this.draft).some(s => s.pack === filter)) this.filter = filter;
      this.selected = selected;
      this.drawList();
      this.find(".mv-list").scrollTop = offset;
      if (sidebar) this.find(".mv-sources").scrollTop = sidebar;
      const field = this.find('[name="lots"]');
      if (field && keepQuantity && quantity && this.selected === selected) {
        field.value = quantity;
        this.drawTotals();
      }
    }

    drawSources() {
      const panel = this.find(".mv-sources");
      const scroll = panel.scrollTop;
      panel.innerHTML = sourcePanel(this.draft, this.items, this.labels, this.filter);
      panel.scrollTop = scroll;
    }

    filterItems(id) {
      this.filter = id;
      this.find('[name="category"]').value = "";
      this.find('[name="search"]').value = "";
      this.drawList();
      this.find(".mv-list").scrollTop = 0;
    }

    async changeSource(id, add) {
      if (this.mode !== "manage" || !game.user.isGM || !id) return;
      const next = structuredClone(this.draft);
      setSource(next, id, add);
      if (add) {
        this.find('[name="pack"]').value = "";
        if (this.loaded.has(id)) return;
        const data = await catalogue(game, next, game.user, this.rules, id);
        if (!data.packs.has(id)) throw new Error("Could not load this Item compendium.");
        this.loaded.set(id, data.packs.get(id));
        this.items = gear([...this.items, ...data.items], this.rules);
      } else {
        this.loaded.delete(id);
        this.items = this.items.filter(item => itemPack(item) !== id);
      }
      this.draft = next;
      this.dirty = true;
      this.labels = sourceLabels(this.loaded);
      this.find('[name="pack"]').innerHTML = addOptions(this.optionsForStock, this.draft);
      const types = [...new Set(this.items.map(i => i.type))].sort();
      this.find('[name="category"]').replaceChildren(new Option("All types", ""), ...types.map(t => new Option(t, t)));
      this.filterItems(add ? id : "");
      this.find('.mv-sources [aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    }

    drawList() {
      const managing = this.mode === "manage";
      if (managing) this.drawSources();
      const offers = managing ? this.items.map(item => ({ item })) : stock(this.items, this.draft, this.rules, this.complete);
      const rows = this.mode === "sell" ? resale(this.actor?.items.contents ?? [], offers) : offers;
      const filters = this.mode === "buy" ? {
        inStock: this.buyFilters.inStock, affordable: this.buyFilters.affordable && this.account.balance !== null,
        balance: this.account.balance,
      } : {};
      this.shown = visible(rows, this.find('[name="search"]').value, this.find('[name="category"]').value,
        managing ? this.filter : this.find('[name="source"]')?.value, filters);
      if (!this.shown.some(row => rowId(row) === this.selected)) this.selected = this.shown[0] && rowId(this.shown[0]);
      this.find("[data-count]").textContent = `${this.shown.length} of ${rows.length}`;
      if (managing) {
        for (const button of this.root.querySelectorAll(".mv-tools button")) button.disabled = !this.shown.length;
      }
      this.find(".mv-list").innerHTML = list(this.shown, this.mode, this.draft, this.selected, this.rules, this.account.unit, this.labels);
      if (!managing) this.drawDetail();
    }

    drawDetail() {
      this.row = this.shown.find(row => rowId(row) === this.selected);
      this.find(".mv-detail").innerHTML = detail(this.row, this.mode, this.account.unit);
      if (this.find('[name="lots"]')) this.drawTotals();
    }

    drawTotals() {
      this.find(".mv-totals").innerHTML = totals(this.row, this.mode, this.actor,
        this.find('[name="lots"]').valueAsNumber, this.draft.open, game.users.activeGM);
    }

    input(field) {
      if (field.name === "search") return this.drawList();
      if (field.name === "lots") return this.drawTotals();
      if (this.mode === "buy" && ["inStock", "affordable"].includes(field.name)) {
        this.buyFilters[field.name] = field.checked;
        return this.drawList();
      }
      if (this.mode !== "manage" || field.tagName !== "INPUT") return;
      this.dirty = true;
      const line = field.closest("[data-id]");
      const item = line && this.items.find(entry => entry.uuid === line.dataset.id);
      if (field.name === "included") {
        setIncluded(this.draft, [item], field.checked);
        this.drawSources();
      } else if (field.name === "open") this.draft.open = field.checked;
      else if (field.name === "stock") {
        const source = activeSources(this.draft).find(s => s.pack === itemPack(item));
        const blank = field.value === "" && !field.validity.badInput;
        setQuantity(source, item.id, blank ? undefined : field.valueAsNumber);
      } else if (field.name === "price") {
        const source = activeSources(this.draft).find(s => s.pack === itemPack(item));
        if (field.value === "" && !field.validity.badInput) delete source.prices[item.id];
        else source.prices[item.id] = field.valueAsNumber;
        line.querySelector(".mv-price").innerHTML = pricePreview(item, this.draft, this.rules, this.account.unit);
      } else if (["margin", "buyback"].includes(field.name)) {
        this.draft[field.name] = field.valueAsNumber;
        this.drawList();
      }
    }

    async select(field) {
      if (field.name === "category" || field.name === "source") return this.drawList();
      if (field.name === "actor") {
        this.actorId = field.value;
        return this.reloadStock({ keepQuantity: false });
      }
      if (field.name === "vendor") {
        if (!await this.discard()) { field.value = this.vendorId; return; }
        this.vendorId = field.value;
        this.buyFilters = {};
        this.selected = null;
      }
      if (field.name === "pack") return this.changeSource(field.value, true);
      await this.render({ force: true });
    }

    async perform(action) {
      if (this.busy) return;
      this.busy = true;
      this.root.setAttribute("aria-busy", "true");
      try { await action(); }
      catch (error) { notify(error); }
      finally {
        this.busy = false;
        this.root.removeAttribute("aria-busy");
      }
    }

    async editShown() {
      if (!game.user.isGM || this.mode !== "manage" || !this.shown.length) return;
      const items = this.shown.map(row => row.item);
      const changes = await DialogV2.prompt({
        window: { title: "Bulk edit shown items" }, modal: true, rejectClose: false,
        content: bulkEditor(items.length, new Set(items.map(itemPack)).size, this.account.unit),
        render: (_event, dialog) => {
          const fields = dialog.element.querySelector("form").elements;
          fields.unlimited.addEventListener("change", () => { fields.stock.disabled = fields.unlimited.checked; });
          fields.resetPrice.addEventListener("change", () => { fields.price.disabled = fields.resetPrice.checked; });
        },
        ok: { label: "Apply to draft", callback: (_event, button) => bulkValues(button.form.elements) },
        buttons: [{ action: "cancel", label: "Cancel", type: "button", callback: () => false }],
      });
      if (!changes || !Object.keys(changes).length) return;
      this.draft = bulkEdit(this.draft, items, changes);
      this.dirty = true;
      this.drawList();
    }

    async inspect() {
      if (this.mode === "manage" || !this.row) return;
      const row = await inspectOffer(game, this.vendorId, this.actorId, this.row);
      const dialog = new DialogV2({
        window: { title: "Inspect item" }, position: { width: 440 },
        content: inspection(row, this.account.unit, this.labels.get(itemPack(row.item))),
        buttons: [{ action: "close", label: "Close", default: true }],
      });
      await dialog.render({ force: true });
    }

    async action(action, id) {
      if (action === "bulk") return this.editShown();
      if (action === "inspect") return this.inspect();
      if (action === "refresh" && this.mode !== "manage") return this.reloadStock({ reuseCatalogue: false });
      if (action === "filter") return this.filterItems(id);
      if (action === "remove") return this.changeSource(id, false);
      if (action === "select") {
        this.selected = id;
        for (const button of this.root.querySelectorAll('[data-do="select"]')) {
          button.setAttribute("aria-pressed", String(button.dataset.id === id));
        }
        return this.drawDetail();
      }
      if (["plus", "minus"].includes(action)) {
        const field = this.find('[name="lots"]');
        if (action === "plus") field.stepUp();
        else field.stepDown();
        return this.drawTotals();
      }
      if (action === "purse" && game.user.isGM && this.actor && this.account.separate) {
        const previous = this.account.balance;
        const amount = await DialogV2.prompt({
          window: { title: "Set vendor purse" }, rejectClose: false,
          content: `<label>${html(this.actor.name)} · ${html(this.account.unit)}
            <input name="amount" type="number" step="1" min="0" required value="${this.account.balance ?? 0}"></label>
            <p>This separate balance is shared across this character’s shops.</p>`,
          ok: { label: "Set balance", callback: (_event, button) => button.form.elements.amount.valueAsNumber },
        });
        if (typeof amount === "number") {
          await requests.submit({ action: "purse", actorId: this.actor.id, amount, previous });
          await this.render({ force: true });
        }
        return;
      }
      if (action === "trade") {
        const request = tradeRequest(this.vendorId, this.actor, this.row, this.mode, this.find('[name="lots"]').valueAsNumber);
        const button = this.find('[data-do="trade"]');
        button.disabled = true;
        button.textContent = "Trading…";
        try { ui.notifications.info(await requests.submit(request)); }
        finally { if (this.rendered) await this.reloadStock({ keepQuantity: false }); }
        return;
      }
      if (action === "save") {
        const funds = parseVendorFunds(this.find('[name="funds"]').value, this.account.unit);
        if (funds === undefined) delete this.draft.funds;
        else this.draft.funds = funds;
        validateShop(this.draft);
        await requests.submit({ action: "save", vendorId: this.vendorId, draft: this.draft, previous: this.previous });
        ui.notifications.info("Vendor saved.");
        if (this.draft.open) this.mode = "buy";
      } else if (action === "include" || action === "exclude") {
        setIncluded(this.draft, this.shown.map(row => row.item), action === "include");
        this.dirty = true;
        return this.drawList();
      } else {
        if (!await this.discard()) return;
        if (action === "new" && game.user.isGM) {
          const types = vendorTypes(this.rules);
          if (!types.length) throw new Error("Choose an existing world actor for this system.");
          const values = await DialogV2.prompt({
            window: { title: "New vendor NPC" }, rejectClose: false,
            content: `<label>NPC name<input type="text" name="npc" required maxlength="100"></label>
              <label>Actor type<select name="kind">${types.map(type =>
                `<option value="${html(type)}">${html(type)}</option>`).join("")}</select></label>`,
            ok: { label: "Create NPC", callback: (_event, button) => ({
              name: button.form.elements.npc.value.trim(), type: button.form.elements.kind.value,
            }) },
          });
          if (!values?.name || !types.includes(values.type)) return;
          const npc = await game.actors.documentClass.create(values, { renderSheet: false });
          if (!npc) return;
          this.vendorId = npc.id;
          this.mode = "manage";
        } else if (["buy", "sell", "manage"].includes(action)) {
          this.mode = action;
          this.selected = null;
        }
      }
      return this.render({ force: true });
    }
  }

  const app = new VendorWindow();
  function refresh() {
    if (app.rendered && !app.busy && !app.dirty) void app.reloadStock().catch(notify);
  }
  return {
    open: (id, mode) => app.open(id, mode).catch(notify),
    refresh,
    actorChanged: actor => {
      if (!app.rendered || app.mode === "manage" || app.actor !== actor) return;
      if (app.account.balance !== purse(actor, app.rules).balance) refresh();
    },
    packChanged: pack => {
      if (!app.loaded?.has(pack.collection)) return;
      app.complete = false;
      refresh();
    },
  };
}
