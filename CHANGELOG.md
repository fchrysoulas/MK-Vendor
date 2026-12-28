# MK Vendor changelog

## [1.4.0](https://github.com/fchrysoulas/MK-Vendor/releases/tag/v1.4.0) - 2026-12-28

### Shopping and vendor management

- **Inspect item** opens a read-only view of a vendor’s offer or the
  character’s own gear, including the price per lot and public description.
- **In stock** and **Affordable** filters on Buy combine with search, type
  and compendium. They update with stock and character balance changes.
- GMs can **Bulk edit** the stock, base price and trade availability of
  filtered items. Changes stay in the draft until **Save vendor**.

### Reliability and performance

- Shop saves and separate purse edits now run through the active GM alongside
  trades. A stale purse dialog can no longer overwrite a newer balance.
- Manage shows the correct lot size and asks before discarding unsaved edits
  when the window closes.
- An oversized compendium price now marks just that item **Ask GM** instead
  of blocking the entire shop.
- Automatic stock refreshes reuse loaded compendiums when possible. Manual
  refresh and checkout still load current documents.

## [1.3.0](https://github.com/fchrysoulas/MK-Vendor/releases/tag/v1.3.0) - 2026-12-17

### Vendor funds

- GMs can set **Vendor funds** for each shop. New and existing shops have
  unlimited funds by default. Enter `0` for an empty purse or clear the field
  to restore unlimited funds.
- All tokens and compendiums of one vendor share a balance. Player purchases
  add to it, and buybacks draw from it without touching the NPC's own money.
- Only GMs see the vendor's balance in the shop. If the vendor cannot cover
  a sale, the player sees a warning and keeps the items.

## [1.2.0](https://github.com/fchrysoulas/MK-Vendor/releases/tag/v1.2.0) - 2026-12-16

### Limited stock

- GMs can limit **Stock** for each compendium entry at each vendor. A blank
  count keeps stock unlimited, the default for existing and new items.
- Purchases reduce stock by individual units, even for items sold in lots.
  Players can buy only complete lots. Selling gear back replenishes the
  matching entry, even when it is sold out.
- All players and tokens of a vendor share the same counts. If a trade
  changes stock while a GM is editing, the GM must refresh before saving.

## [1.1.0](https://github.com/fchrysoulas/MK-Vendor/releases/tag/v1.1.0) - 2026-12-16

### Multiple compendiums

- Vendors can combine several Item compendiums. Players can filter by
  source and still trade from accessible packs if another is private or missing.
- Each copy of an item has its own exclusions and base price. Removing and
  re-adding a pack restores those settings. Shops from 1.0 keep their original
  pack, exclusions, prices, adjustment, and buyback rate.
- For gear without a recorded source, a sale now requires a unique name and
  type match across all active packs. Every pack must load, and excluded
  copies count when checking for duplicates.

## [1.0.0](https://github.com/fchrysoulas/MK-Vendor/releases/tag/v1.0.0) - 2026-12-16

### Initial release for Foundry VTT 13 and 14

- GMs can turn world NPCs into shops backed by an Item compendium, exclude
  gear, override prices, and set shop-wide price adjustments and buyback rates.
- Players can double-click a visible vendor token or use **Actors → Vendors**
  to buy and sell gear with an owned character. GMs retain the usual token
  double-click action to open the actor sheet.
- Shops detect common currency, price, and quantity fields across game
  systems. GMs can override the mappings or use a separate character purse.
- The active GM validates trades and updates the character's inventory and
  purse. The player and GM receive a private chat receipt.
