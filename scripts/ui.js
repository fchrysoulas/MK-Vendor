import { canTrade, isNPC, purse, setPurse, systemRules, vendorTypes } from "./system.js";
import { defaultShop, gear, resale, stock, validateShop } from "./model.js";
import { gearPack, saveShop, shops, tradeRequest } from "./trade.js";
import { escapeHTML as html } from "./requests.js";
import { detail, frame, list, pricePreview, rowId, totals, visible } from "./view.js";

const alphabetical = (a, b) => a.name.localeCompare(b.name);
const notify = error => {
  console.error("MK Vendor", error);
  ui.notifications.error(error.message);
};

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
    dirty = false;
    busy = false;

    async open(vendorId, mode) {
      if (this.busy || !await this.discard()) return;
      this.vendorId = vendorId;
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

    async _renderHTML() {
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
      this.draft = structuredClone(saved[this.vendorId] ?? defaultShop(game.packs, this.rules.system));
      this.dirty = false;
      const players = game.actors.contents.filter(a => a.id !== this.vendorId
        && canTrade(a, game.user, this.rules, saved)).sort(alphabetical);
      this.actor = players.find(a => a.id === (this.actorId ?? game.user.character?.id)) ?? players[0];
      this.actorId = this.actor?.id;
      this.account = purse(this.actor, this.rules);
      const packs = gm ? game.packs.contents.filter(p => p.documentName === "Item" && p.visible) : [];
      let loadError;
      this.items = [];
      if (vendor) {
        try {
          const pack = gearPack(game, this.draft, game.user);
          this.items = gear(await pack.getDocuments(), this.rules);
        } catch (error) { loadError = error.message; }
      }
      return frame({ gm, vendor, vendors, saved, actor: this.actor, players, mode: this.mode,
        packs, items: this.items, draft: this.draft, loadError, account: this.account });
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

    drawList() {
      const managing = this.mode === "manage";
      const offers = managing ? this.items.map(item => ({ item })) : stock(this.items, this.draft, this.rules);
      const rows = this.mode === "sell" ? resale(this.actor?.items.contents ?? [], offers) : offers;
      this.shown = visible(rows, this.find('[name="search"]').value, this.find('[name="category"]').value);
      if (!this.shown.some(row => rowId(row) === this.selected)) this.selected = this.shown[0] && rowId(this.shown[0]);
      this.find("[data-count]").textContent = `${this.shown.length} of ${rows.length}`;
      this.find(".mv-list").innerHTML = list(this.shown, this.mode, this.draft, this.selected, this.rules, this.account.unit);
      if (!managing) this.drawDetail();
    }

    drawDetail() {
      this.row = this.shown.find(row => rowId(row) === this.selected);
      this.find(".mv-detail").innerHTML = detail(this.row, this.mode, this.account.unit);
      if (this.row) this.drawTotals();
    }

    drawTotals() {
      this.find(".mv-totals").innerHTML = totals(this.row, this.mode, this.actor,
        this.find('[name="lots"]').valueAsNumber, this.draft.open, game.users.activeGM);
    }

    input(field) {
      if (field.name === "search") return this.drawList();
      if (field.name === "lots") return this.drawTotals();
      if (this.mode !== "manage" || field.tagName !== "INPUT") return;
      this.dirty = true;
      const line = field.closest("[data-id]");
      const id = line?.dataset.id;
      if (field.name === "included") {
        this.draft.excluded = this.draft.excluded.filter(key => key !== id);
        if (!field.checked) this.draft.excluded.push(id);
      } else if (field.name === "open") this.draft.open = field.checked;
      else if (field.name === "price") {
        if (field.value === "") delete this.draft.prices[id];
        else this.draft.prices[id] = field.valueAsNumber;
        const item = this.items.find(entry => entry.id === id);
        line.querySelector(".mv-price").innerHTML = pricePreview(item, this.draft, this.rules, this.account.unit);
      } else if (["margin", "buyback"].includes(field.name)) {
        this.draft[field.name] = field.valueAsNumber;
        this.drawList();
      }
    }

    async select(field) {
      if (field.name === "category") return this.drawList();
      if (field.name === "actor") this.actorId = field.value;
      if (field.name === "vendor") {
        if (!await this.discard()) { field.value = this.vendorId; return; }
        this.vendorId = field.value;
        this.selected = null;
      }
      if (field.name === "pack") {
        if ((this.draft.excluded.length || Object.keys(this.draft.prices).length) && !await DialogV2.confirm({
          window: { title: "Change stock" }, rejectClose: false,
          content: "<p>Use the new compendium and clear this vendor’s exclusions and custom prices?</p>",
        })) { field.value = this.draft.pack; return; }
        const next = { ...this.draft, pack: field.value, excluded: [], prices: {} };
        try {
          const items = gear(await gearPack(game, next, game.user).getDocuments(), this.rules);
          this.draft = next;
          this.items = items;
          this.dirty = true;
          this.find(".mv-warning")?.remove();
          const type = this.find('[name="category"]');
          type.replaceChildren(new Option("All types", ""), ...[...new Set(items.map(i => i.type))].sort().map(t => new Option(t, t)));
          this.drawList();
        } catch (error) { field.value = this.draft.pack; throw error; }
        return;
      }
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

    async action(action, id) {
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
        const amount = await DialogV2.prompt({
          window: { title: "Set vendor purse" }, rejectClose: false,
          content: `<label>${html(this.actor.name)} · ${html(this.account.unit)}
            <input name="amount" type="number" step="1" min="0" required value="${this.account.balance ?? 0}"></label>
            <p>This separate balance is shared across this character’s shops.</p>`,
          ok: { label: "Set balance", callback: (_event, button) => button.form.elements.amount.valueAsNumber },
        });
        if (typeof amount === "number") {
          await setPurse(game, this.actor, amount);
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
        finally {
          if (this.rendered) {
            const search = this.find('[name="search"]').value;
            const category = this.find('[name="category"]').value;
            const offset = this.find(".mv-list").scrollTop;
            await this.render({ force: true });
            if (this.vendorId === request.vendorId && this.mode === request.side) {
              this.find('[name="search"]').value = search;
              this.find('[name="category"]').value = category;
              this.drawList();
              this.find(".mv-list").scrollTop = offset;
            }
          }
        }
        return;
      }
      if (action === "save") {
        validateShop(this.draft);
        await saveShop(game, this.vendorId, this.draft, this.previous);
        ui.notifications.info("Vendor saved.");
        if (this.draft.open) this.mode = "buy";
      } else if (action === "include" || action === "exclude") {
        const excluded = new Set(this.draft.excluded);
        for (const { item } of this.shown) {
          if (action === "exclude") excluded.add(item.id);
          else excluded.delete(item.id);
        }
        this.draft.excluded = [...excluded];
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
  return {
    open: (id, mode) => app.open(id, mode).catch(notify),
    refresh: () => {
      if (app.rendered && !app.busy && !app.dirty) void app.render({ force: true }).catch(notify);
    },
  };
}
