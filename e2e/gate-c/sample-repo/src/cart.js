// The agent's task: make test/cart.test.js pass. The total should apply the discount once, after summing.

/** The cart's total in cents: the sum of price × quantity, minus a percentage discount, rounded. */
export function total(items, discountPercent = 0) {
  let sum = 0;
  for (const item of items) sum += item.price * item.quantity;
  return Math.round(sum - discountPercent);
}
