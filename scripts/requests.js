import { MODULE } from "./system.js";
import { checkout } from "./trade.js";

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
    if (data?.status !== "pending" || !data.request || !data.id || !message.id
        || data.gm !== game.user.id || game.users.activeGM?.id !== game.user.id
        || message.author?.id !== userId || !message.whisper.includes(game.user.id)
        || message.whisper.some(id => id !== userId && id !== game.user.id)
        || handled.has(message.id)) return;
    handled.add(message.id);
    setTimeout(() => handled.delete(message.id), 60000);
    const request = { ...data.request };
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
        result = await checkout(game, userId, request, runtime, deadline);
      } catch (error) {
        console.warn("MK Vendor | Checkout failed", error);
        status = "failed";
        result = error.message;
      }
      await message.update({
        content: `<p><strong>MK Vendor</strong> · ${escapeHTML(result)}</p>`,
        [`flags.${MODULE}.status`]: status,
        [`flags.${MODULE}.result`]: result,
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
    if (!gm) throw new Error("An active GM is needed for trades.");
    const id = runtime.randomID();
    const waiting = Promise.withResolvers();
    pending.set(id, { ...waiting, gm });
    const timer = setTimeout(() => waiting.reject(new Error(
      "Trade unconfirmed. Check the receipt, inventory and vendor stock before retrying.")), 30000);
    void Promise.resolve().then(() => runtime.send({
      content: "<p>MK Vendor · Checking trade…</p>",
      whisper: [...new Set([game.user.id, gm])],
      flags: { [MODULE]: { id, gm, status: "pending", request } },
    })).then(message => {
      if (!message) waiting.reject(new Error("Trade request cancelled."));
    }).catch(waiting.reject);
    try { return await waiting.promise; }
    finally { clearTimeout(timer); pending.delete(id); }
  }

  return { created, updated, submit };
}
