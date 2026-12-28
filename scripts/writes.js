// Only the elected GM writes. A per-client queue alone cannot prevent a
// second GM from replacing the registry with a pre-trade snapshot.
const writes = new WeakMap();

export function serialize(game, task) {
  const result = (writes.get(game) ?? Promise.resolve()).then(() => {
    if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) {
      throw new Error("The active GM changed. Refresh and try again.");
    }
    return task();
  });
  writes.set(game, result.catch(() => {}));
  return result;
}

// For forwarded edits, check the server-attributed sender again after
// waiting in the queue, not the identity or role claimed in the payload.
export function serializeEdit(game, origin, task) {
  const userId = origin ? origin.userId : game.user.id;
  return serialize(game, () => {
    const editor = game.users.get(userId);
    if (!editor?.active || !editor.isGM) throw new Error("Only a connected GM can edit a vendor.");
    if (origin && (!Number.isFinite(origin.deadline) || Date.now() > origin.deadline)) {
      throw new Error("Request expired. Refresh the shop.");
    }
    return task(editor);
  });
}
