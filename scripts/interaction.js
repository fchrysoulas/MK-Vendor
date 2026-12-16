import { shops } from "./trade.js";

const boundManagers = new WeakSet();
const boundDirectories = new WeakSet();

function playerShop(game, id) {
  return !game.user.isGM && id && game.actors.has(id) && shops(game)[id]?.open === true;
}

function vendorAt(game, token, canvas) {
  // Unlinked tokens have a synthetic actor. The shop belongs to the world
  // actor referenced by the token document, regardless of its link mode.
  const id = token.document?.actorId ?? token.actor?.id;
  if (!playerShop(game, id) || token.isPreview || token.destroyed || token.visible === false
    || token.isVisible === false || token.document?.hidden || token.document?.isSecret
    || !token.layer?.active || token.layer._draggedToken || canvas?.regions?._placementContext
    || canvas?.controls?.ruler?.active || (game.activeTool && game.activeTool !== "select")) return null;
  return id;
}

export function bindToken(game, token, open, canvas) {
  const manager = token.mouseInteractionManager;
  if (!manager?.callbacks || !manager.permissions || boundManagers.has(manager)) return;
  const previous = manager.callbacks.clickLeft2;
  const allowed = manager.permissions.clickLeft2;
  boundManagers.add(manager);
  // Only the double-click action changes. Never grant actor or sheet permissions.
  manager.permissions.clickLeft2 = function (...args) {
    if (vendorAt(game, token, canvas)) return true;
    return typeof allowed === "function" ? allowed.apply(this, args) : allowed !== false;
  };
  manager.callbacks.clickLeft2 = function (event, ...args) {
    const id = vendorAt(game, token, canvas);
    if (!id) return previous?.call(this, event, ...args);
    event.stopPropagation();
    void open(id, "buy");
    return true;
  };
}

export function bindDirectory(game, root, open) {
  if (!root || boundDirectories.has(root)) return;
  boundDirectories.add(root);
  // The directory activates the sheet on the first click. Handle that action
  // once so a double-click cannot open a sheet behind the shop.
  root.addEventListener("click", event => {
    const target = event.target.closest('[data-action="activateEntry"], .entry-name, .document-name, .thumbnail');
    const row = target?.closest("[data-entry-id], [data-document-id]");
    const id = row?.dataset.entryId ?? row?.dataset.documentId;
    if (!playerShop(game, id)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.detail < 2) void open(id, "buy");
  }, true);
}

export function registerInteractions(game, open) {
  const attach = token => bindToken(game, token, open, globalThis.canvas);
  // Foundry installs a new interaction manager just after firing drawToken.
  Hooks.on("drawToken", token => queueMicrotask(() => attach(token)));
  Hooks.on("canvasReady", canvas => {
    for (const token of canvas.tokens?.placeables ?? []) attach(token);
  });
}
