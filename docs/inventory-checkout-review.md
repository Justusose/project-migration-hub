# Inventory and checkout rule audit

## Rule

Stock-backed checkout must reserve the combined quantity of each product/variant atomically with its order and payment intent. A failed or expired unpaid checkout must not keep inventory unavailable. Delivery must match an area the merchant supports; a missing match must never mean free delivery.

## Checked paths

| Surface | Result |
| --- | --- |
| Public storefront checkout, Paystack and WhatsApp | Stock holds, payment intent, inquiry, coupon and counters commit in one PostgreSQL transaction. Paystack initialization happens only after that commit. Duplicate cart lines are aggregated in both application code and PostgreSQL. |
| Checkout persistence / PostgreSQL bundle | Removed separate stock deductions and zero-clamping. The database rejects conflicting quantities and duplicate order commits. Stock-backed checkout cannot fall back to file storage. |
| Product/variant stock changes | Product rows lock in deterministic order. Inventory versions reject stale writes, active holds prevent stock reduction below reserved quantities, and negative manual adjustments are rejected. |
| Payment verification, signed provider webhook, admin/manual payment-status updates | Payment-table triggers recognize confirmed/overpaid states, consume stock once, and leave partial payments reserved. Existing merchant and pending-order status paths also invoke reconciliation. Previously settled rows without reservations are not backfilled. |
| Provider initialization failure | A transaction cancels the unpaid order/intent and releases its holds. |
| Seller cancellation, pending-order cancellation and order-pipeline cancellation | Reservation cancellation is idempotent; confirmed inventory is not restored automatically. |
| Expiry | Holds expire after 30 minutes and immediately cease blocking later purchases. Hourly cleanup records expiry movements. Payment after expiry is rejected for inventory fulfillment and requires merchant reconciliation rather than overselling. |
| Shopper delivery selector, bag totals and checkout buttons | Unsupported/missing areas cannot submit; the display no longer presents a zero-fee completed total. Pickup and explicitly configured free-delivery areas remain valid. |
| Product delivery estimator | Missing areas do not produce a free-delivery estimate. |
| Seller order creation, order editing and delivery forms | Configured delivery-area fees are authoritative. Fee entry is read-only; unsupported areas are rejected. Unrelated actions do not recalculate historical delivery charges. |
| WhatsApp payment attachments, manual payment-link generation, automatic follow-up payment links | These paths use existing order amounts or free-form item summaries and do not perform a second stock deduction. Inventory-backed records reconcile through the shared payment/order triggers. Free-form/custom orders without catalog identities remain non-inventory-backed; quantities must not be inferred from text. |
| Platform subscription payment | No merchant product inventory or buyer delivery calculation; unchanged. |
| Account/data deletion | The existing full-tenant deletion transaction also removes reservation/history records before deleting catalog stock. |
| Security | Sellers may read only their own reservations/history. Service-only transaction functions manage holds, and movement history is append-only outside the existing privileged full-account deletion workflow. |

## Verification

- Isolated PostgreSQL lifecycle tests cover competing checkouts, aggregate/variant quantities, rollback, confirmation, partial payment, cancellation, expiry, stale inventory, and movement history.
- Real checkout-handler tests submit buyer input, read back the resulting order-bound intent and hold, and prove unsupported areas/repeated lines create no financial records.
- Live database inspection verified that the duplicate guard, privacy cleanup, and inventory-version guard are installed.
- No merchant's settled records were modified. No live Paystack charge was attempted. A live buyer walkthrough is unavailable because there are no published storefronts in the connected database.
- Pre-existing role-function and leaked-password warnings are outside this change.