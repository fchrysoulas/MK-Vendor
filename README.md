# MK Vendor

Turn a world actor into a shop and let players double-click its token to
trade. Each shop combines gear from one or more Item compendiums. The GM
chooses the sources, exclusions, stock counts, prices and funds for each NPC. MK Vendor works
independently of any campaign or game system.

See the [changelog](https://github.com/fchrysoulas/MK-Vendor/blob/main/CHANGELOG.md)
for changes in each release.

## Install

In Foundry VTT 13 or 14, go to **Setup → Add-on Modules → Install Module**.
Paste this URL into **Manifest URL** and click **Install**.

```text
https://github.com/fchrysoulas/MK-Vendor/releases/latest/download/module.json
```

In your world, enable **MK Vendor** under **Manage Modules**. Give players
Observer access to each Item compendium they can trade from. Keep one GM connected
to process purchases and sales.

Use **Update** on the module in Setup for future versions. The module ID
stays `mk-vendor`, so existing world shop settings carry over.

For manual installation, extract the [release ZIP](https://github.com/fchrysoulas/MK-Vendor/releases/latest/download/mk-vendor.zip)
inside `Data/modules/mk-vendor/` with Foundry stopped. The file
`Data/modules/mk-vendor/module.json` should sit alongside `scripts/` and `styles/`.

## Set up a vendor

1. Right-click a world NPC in **Actors** and choose **Manage vendor**.
   Alternatively, open **Actors → Vendors → Manage** and choose an actor
   or **New NPC**. The creation dialog offers the world's actor types.
2. Use **+ Add compendium** for each source you want. New vendors start with
   a suggested pack when available. Check the list on the left and use
   **×** to remove a source. Each refresh includes newly added gear.
3. Click a compendium on the left to see its gear. Clear an item's **Trade**
   checkbox to exclude it from buying and selling at this vendor. Use search
   and type filters with **Exclude shown** or **Include shown** to change
   only the displayed rows. Click **All items** to review the combined list.
4. Enter a count in **Stock** for any item with a limited supply. Leave
   the field blank for unlimited stock. **Lot of 3**, for example, means
   the price covers three items but the stock count is still in single units.
5. Leave **Vendor funds** blank for unlimited money or enter a starting balance.
   Set **Adjustment %** and **Buyback %**, check **Open to players**, and
   click **Save vendor**. Opening shares the actor’s name and portrait.
   Place a token for the actor on the scene. Both linked and unlinked
   tokens use the same shop.
6. Clear **Open to players** and save to close a shop. Its settings stay
   in the world, keyed by actor ID.

Closing the window with unsaved edits prompts you to discard them. Choose
**No** to keep editing. With multiple GMs online, the active GM processes
all saves, purse edits and trades in order. Other GMs send edits through a
private chat request and receive a confirmation or a reason for rejection.

The same item can appear in several compendiums. Each copy has its own
checkbox, stock count and base price. The vendor remembers these choices if you remove
and later add the same compendium. Shops created in version 1.0 retain
their original pack, exclusions, prices, adjustment and buyback rate.

Players can filter the combined list by compendium. If a pack is unavailable
or private, players can still trade from the other accessible packs.

A player can double-click a visible vendor token with the selection tool.
The shop opens on **Buy**. GMs keep the usual sheet action. Hidden and secret
tokens, other tools, and closed shops retain normal Foundry interactions.
Actor ownership stays unchanged. Players can also open a shop through
**Actors → Vendors**. Opening a shop makes it available from that menu
independently of token placement.

## Stock

Open **Manage vendor**, edit the **Stock** column and click **Save vendor**.
All existing items and newly discovered gear start with unlimited stock.

| Stock field | What players see |
| --- | --- |
| Blank (∞) | Unlimited supply. Buying and selling leave it unlimited. |
| Positive whole number | The number of individual units remaining. |
| 0 | Sold out. The vendor can still buy the item back when buyback is enabled. |

A purchase subtracts the units acquired. Selling to a vendor adds the units
to that vendor’s matching compendium entry. These counts are shared by all
players and all tokens of the same vendor. Another NPC keeps separate stock.

For example, a vendor has seven candles and sells them in lots of three.
Buying two lots leaves one candle. The next lot becomes available once the
vendor has at least three. Selling one lot back brings the count to four.

Enter a new count to restock manually, or clear the field to restore unlimited
stock. If another trade changes the shop during an edit, refresh before saving
to see the current counts and balance.

### Bulk edit

In **Manage**, select a compendium or **All items**, then narrow the list
by name and type. Click **Bulk edit** and check the number of items and
compendiums. The edit applies to every matching row, including excluded
items and rows below the fold. Other items and disabled packs stay unchanged.

- **Stock** sets an absolute number of individual units. Enter `0` for sold
  out or check **Unlimited stock** to clear the limit.
- **Base price per lot** sets one positive whole price before the vendor’s
  adjustment. Check **Use compendium prices** to remove overrides.
- **Trade** includes or excludes the matching items for buying and selling.

Unlike the individual row fields, blank bulk fields **keep current values**.
Click **Apply to draft** to preview the result, then **Save vendor** to make
it available to players. **Cancel** leaves the draft unchanged.

## Vendor funds

New and existing shops have unlimited funds by default. In **Manage vendor**,
enter a whole amount in **Vendor funds** and click **Save vendor**. In a coin
system, enter copper pieces or a combination such as `12 gp 5 sp`. Enter `0`
for an empty purse. Clear the field and save to restore unlimited funds.

All tokens and compendiums of one vendor share a balance. Each purchase adds
the price the character pays. Each sale subtracts the buyback payout.
For example, a vendor with 20 credits who sells an item for 12 credits has 32.
Buying it back at 50% leaves the vendor with 26 credits.

Only GMs see the vendor’s balance in the shop. Players see their own purse
and trade amounts. If the vendor cannot cover the full payout, the player
sees a warning and keeps the items. The GM checks funds again at checkout.
The balance is stored with stock in Foundry’s shared world settings, so it
can be read by scripts with access to those settings.

## Currency and inventory

MK Vendor uses native Foundry Item compendiums and embedded actor Items.
It reads common currency, cost and quantity fields automatically. In
**Configure Settings → MK Vendor**, the GM can set world-wide mappings.

| Setting | Automatic behavior | Example override |
| --- | --- | --- |
| Character balance | Checks `coins`, `currency`, `credits`, `money`, `cash` and `gold`, including numeric `value` fields | `system.resources.cash.value` or `vendor` |
| Currency label | Uses the numeric field name, or credits for a separate purse | `marks` |
| Item price | Reads `price` or `cost`, including numeric values, coin objects and amounts with a denomination | `system.market.value` |
| Item quantity | Reads `quantity` or `quantity.value`. Items without a stack field trade individually | `system.stack.size` or `single` |

Paths refer to existing fields under `system`. Use a whole-number balance,
price and quantity in the same unit. For a multi-coin purse, the base unit
is copper. The module recognizes 10 cp per sp, 50 cp per ep, 100 cp per gp
and 1,000 cp per pp. It makes change using the supported denominations.

For systems with currency stored as inventory items or other special
accounting, choose **vendor** as the character balance. The module also
uses this separate purse when it finds no native balance field. As GM,
open **Buy**, select a character, and click **Set purse** to enter a balance.
This balance starts at zero and is shared across that character’s shops.
If the balance changes while the dialog is open, refresh before setting it
again. This prevents an older edit from overwriting a trade.
The character’s native funds stay separate. A missing explicitly mapped
balance blocks checkout until the GM corrects the path.

## Prices

Leave **Base** empty to follow the compendium or enter a positive price
in the base unit for that vendor. Items marked **Ask GM** need a price
before trading. A compendium price too large to calculate safely affects
only that item; enter a smaller override to make it tradable. Check the
quantity mapping if a priced item remains unavailable.

The adjustment takes whole percentages from −99 to +10,000. Positive
values raise prices and negative values give a discount. The vendor pays
50% of the adjusted price by default. Set buyback from 0% (purchases only)
to 100%. For a 10-credit item and a +20% adjustment, the character pays 12
credits to buy and receives 6 credits to sell at the default rate.

Each price rounds to the nearest base unit per lot with a minimum of one
for positive rates. Explicit `item-piles.system.quantityForPrice` flags
define bundles for stackable gear. A three-item lot gives three items per
purchase and takes three from one stack on resale.

## Trade

On **Buy**, combine search, type and compendium with these filters:

- **In stock** shows gear with unlimited stock or at least one complete lot.
  An item can still need a price from the GM.
- **Affordable** compares one lot at the adjusted price to the selected
  character’s purse. It hides **Ask GM** items but does not check stock.

Use both to find gear in stock within budget. The filters follow the
selected character and survive stock updates and refreshes.

Select **Inspect item** for a read-only view of the gear, including its
artwork, source, price, lot size and available stats. **Buy** shows the
compendium item, even if sold out. **Sell** shows the character’s own copy
and buyback price. Descriptions appear as plain text without interactive
links or rolls. Inspection neither reserves stock nor starts a trade.

Choose an owned character and select gear on **Buy** or **Sell**. Check
the quantity, total and remaining balance. The gold button confirms the
trade. Automatic stock updates reuse the open window’s loaded compendiums
when possible. The refresh button reloads compendiums and character data.
Checkout always verifies the current offer on the GM client. A macro can
call `game.modules.get("mk-vendor").api.open()` or pass a world actor ID
to `open`.

The Sell tab accepts carried, identified, intact, unequipped gear matching
the vendor’s stock. Extinguish active lights first. Gear matches by compendium
source. Older copies without a source can match a unique name and type
when all active compendiums are available. Excluded copies count toward
this uniqueness check.
Selling part of a stack leaves the remaining quantity on the character.

Each exchange updates the character’s inventory and purse, plus any limited
stock and funds in the shop. The NPC’s own inventory and currency and the
source compendiums stay unchanged.
An active GM processes trades in order and rechecks ownership, price,
availability, quantity and funds. A private chat receipt goes to the trader
and that GM. If the GM disconnects or a receipt stays pending, check the
character’s inventory, the vendor’s stock and both balances before retrying.

## Development

Use Node.js 24 and the platform ZIP tools (`tar.exe` on Windows or
`zip` and `unzip` on Linux and macOS). Run `npm test` and `npm run build`.
The build produces `dist/module.json` and `dist/mk-vendor.zip`.

In a test world, sign in as GM and as a player owning one character.
Double-click a vendor token from both clients. Check that the player sees
the shop and the GM sees the actor sheet. Set stock to two complete lots.
Buy both, check **Sold out**, sell one back, then compare the inventory,
stock count and both balances with the receipts. Set vendor funds to zero,
verify a sale is blocked, then clear the field and try again. Check that only
the GM sees the vendor’s balance. Close the shop and verify the player menu updates.
In Manage, check the lot label and try cancelling a close with unsaved edits.
Bulk edit a filtered subset and confirm that hidden rows and the player’s
view stay unchanged until save. Inspect an item with a secret section as
the player, then check both Buy filters across a purchase and a refresh.
With a second GM connected, save a different shop during a purchase and
confirm the first shop keeps its new stock and funds. Try submitting a
separate purse edit opened before the purchase; it should be rejected.

### Publishing a new version

1. Update `version` and the matching version in `download` in `module.json`.
   Keep the `manifest` URL stable.
2. Run `npm test` and `npm run build`. Commit and push the changes to GitHub.
3. Tag that commit with the corresponding version, for example `v1.2.1`,
   and push the tag. GitHub Actions checks the tag and manifest, runs the
   tests, and publishes both files together as a GitHub release.
