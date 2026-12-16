/**
 * Listing availability arithmetic (FR-029b). `remaining` is `listings.availability_remaining`:
 * `null` means unlimited (services, wants). A deal without a quantity (a service) takes one unit
 * from a finite stock.
 */

/** Units a version takes from a finite stock: its quantity, or one for a version without quantity. */
export function unitsTaken(qty: number | null): number {
  return qty === null ? 1 : qty;
}

function isValidQuantity(qty: number | null): boolean {
  return qty === null || (Number.isInteger(qty) && qty >= 1);
}

/** True when `qty` units can be taken from `remaining`; an invalid quantity can never be taken. */
export function canTake(remaining: number | null, qty: number | null): boolean {
  if (!isValidQuantity(qty)) return false;
  if (remaining === null) return true;
  return unitsTaken(qty) <= remaining;
}
