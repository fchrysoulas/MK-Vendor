import { MODULE, isNPC, registerSettings, systemRules } from "./system.js";
import { bindDirectory, registerInteractions } from "./interaction.js";
import { createRequests } from "./requests.js";
import { shops } from "./trade.js";
import { createVendorUI } from "./ui.js";

Hooks.once("init", () => {
  game.settings.register(MODULE, "shops", { scope: "world", config: false, type: Object, default: {} });
  const requests = createRequests(game, {
    randomID: () => foundry.utils.randomID(),
    modifyBatch: foundry.documents.modifyBatch,
    send: data => game.messages.documentClass.create(data),
  });
  const shop = createVendorUI(game, requests);
  registerSettings(game, shop.refresh);
  registerInteractions(game, shop.open);
  game.modules.get(MODULE).api = { open: vendorId => shop.open(vendorId) };
  Hooks.on("createChatMessage", requests.created);
  Hooks.on("updateChatMessage", requests.updated);
  for (const event of ["createSetting", "updateSetting"]) {
    Hooks.on(event, setting => {
      if (setting.key === `${MODULE}.shops`) shop.refresh();
    });
  }
  Hooks.on("userConnected", shop.refresh);
  Hooks.on("updateCompendium", shop.packChanged);
  Hooks.on("updateActor", shop.actorChanged);
  Hooks.on("renderActorDirectory", (_app, element) => {
    const root = element instanceof HTMLElement ? element : element[0];
    bindDirectory(game, root, shop.open);
    const header = root?.querySelector(".directory-header");
    if (!header || header.querySelector(".mv-launch")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mv-launch";
    button.innerHTML = '<i class="fa-solid fa-store" aria-hidden="true"></i> Vendors';
    button.addEventListener("click", () => shop.open());
    header.append(button);
  });
  Hooks.on("getActorContextOptions", (app, options) => {
    if (app.collection !== game.actors) return;
    const npc = element => {
      const row = element instanceof HTMLElement ? element : element[0];
      return game.actors.get(row.dataset.entryId ?? row.dataset.documentId);
    };
    const visible = element => {
      const actor = npc(element);
      return isNPC(actor, systemRules(game)) && (game.user.isGM || shops(game)[actor.id]?.open);
    };
    const open = element => shop.open(npc(element).id, game.user.isGM ? "manage" : "buy");
    const label = game.user.isGM ? "Manage vendor" : "Visit vendor";
    if (game.release.generation >= 14) {
      options.push({ label, icon: "fa-solid fa-store", visible, onClick: (_event, element) => open(element) });
    } else {
      options.push({ name: label, icon: '<i class="fa-solid fa-store"></i>', condition: visible, callback: open });
    }
  });
});
