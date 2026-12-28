import { MODULE, setPurse } from "./system.js";
import { checkout, saveShop } from "./trade.js";

const isEdit = request => request.action === "save" || request.action === "purse";

async function edit(game, request, origin) {
  if (request.action === "save") {
    await saveShop(game, request.vendorId, request.draft, request.previous, origin);
    return "Vendor saved.";
  }
  await setPurse(game, game.actors.get(request.actorId), request.amount, request.previous, origin);
  return "Purse updated.";
}

export function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/gu, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

// Private, server-attributed ChatMessages double as receipts. Only creation can
// request a trade. Edits to a receipt never trigger checkout.
export function createRequests(game, runtime) {
  let queue = Promise.resolve();
  const handled = new Set();
  const pending = new Map();

  function created(message, options, userId) {
    const data = message.flags?.[MODULE];
    if (!userId || data?.status !== "pending" || !data.request || !data.id || !message.id
        || data.gm !== game.user.id || game.users.activeGM?.id !== game.user.id
        || message.author?.id !== userId || !message.whisper.includes(game.user.id)
        || message.whisper.some(id => id !== userId && id !== game.user.id)
        || handled.has(message.id)) return;
    handled.add(message.id);
    setTimeout(() => handled.delete(message.id), 60000);
    const request = structuredClone(data.request);
    const editing = isEdit(request);
    // Chat timestamps use the wall clock. Count down from receipt on the GM
    // client so time spent waiting on earlier purchases also consumes the limit.
    const now = Date.now();
    const serverTime = game.time?.serverTime;
    const clock = Math.abs(serverTime - now) < 86400000 ? serverTime : now;
    const deadline = now + 25000 - Math.max(0, clock - Number(message.timestamp));
    queue = queue.then(async () => {
      let result;
      let status = "complete";
      try {
        if (!Number.isFinite(deadline) || deadline < Date.now()) {
          throw new Error("Request expired. Refresh the shop.");
        }
        result = editing ? await edit(game, request, { userId, deadline })
          : await checkout(game, userId, request, runtime, deadline);
      } catch (error) {
        console.warn("MK Vendor | Request failed", error);
        status = "failed";
        result = error.message;
      }
      await message.update({
        content: `<p><strong>MK Vendor</strong> · ${escapeHTML(result)}</p>`,
        [`flags.${MODULE}.status`]: status,
        [`flags.${MODULE}.result`]: result,
        ...(editing ? { [`flags.${MODULE}.-=request`]: null } : {}),
      });
    }).catch(error => console.error("MK Vendor | Check inventory and coins. Receipt update failed.", error));
    return queue;
  }

  function updated(message, changes, options, userId) {
    const data = message.flags?.[MODULE];
    const wait = pending.get(data?.id);
    if (!wait || userId !== wait.gm || !game.users.get(userId)?.isGM || message.author?.id !== game.user.id
        || !["complete", "failed"].includes(data.status)) return;
    if (data.status === "complete") wait.resolve(data.result);
    else wait.reject(new Error(data.result));
  }

  async function submit(request) {
    const gm = game.users.activeGM?.id;
    if (!gm) throw new Error("An active GM is needed.");
    const editing = isEdit(request);
    if (editing && !game.user.isGM) throw new Error("Only a GM can edit a vendor.");
    // Keep local edits out of chat. Other GMs use the same authenticated
    // private request channel as traders, never a second registry writer.
    if (editing && gm === game.user.id) return edit(game, request);
    const id = runtime.randomID();
    const waiting = Promise.withResolvers();
    pending.set(id, { ...waiting, gm });
    const timer = setTimeout(() => waiting.reject(new Error(
      editing ? "Edit unconfirmed. Refresh before retrying."
        : "Trade unconfirmed. Check the receipt, inventory and vendor stock before retrying.")), 30000);
    void Promise.resolve().then(() => runtime.send({
      content: editing ? "<p>MK Vendor · Checking edit…</p>" : "<p>MK Vendor · Checking trade…</p>",
      whisper: [...new Set([game.user.id, gm])],
      flags: { [MODULE]: { id, gm, status: "pending", request } },
    })).then(message => {
      if (!message) waiting.reject(new Error("Request cancelled."));
    }).catch(waiting.reject);
    try { return await waiting.promise; }
    finally { clearTimeout(timer); pending.delete(id); }
  }

  return { created, updated, submit };
}
