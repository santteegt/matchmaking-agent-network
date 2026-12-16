import type { FC } from 'hono/jsx';
import { field, type Draft } from './kit.js';

/** The terms fields of "Make an offer" and Counter (web-flows F6; names fixed by tests/support/web.ts). */
export const TermsFields: FC<{ values: Draft }> = ({ values: d }) => (
  <>
    <div class="cols">
      <div>
        <label for="price_amount">Price</label>
        <input
          id="price_amount"
          name="price_amount"
          type="text"
          required
          value={d.price_amount ?? ''}
        />
      </div>
      <div>
        <label for="currency">Currency</label>
        <input
          id="currency"
          name="currency"
          type="text"
          maxlength={10}
          required
          value={d.currency ?? ''}
        />
      </div>
      <div>
        <label for="quantity">Quantity</label>
        <input id="quantity" name="quantity" type="number" min={1} value={d.quantity ?? ''} />
      </div>
    </div>
    <p class="hint">Products need a quantity; a service needs a quantity or a scope.</p>
    <label for="scope">Scope</label>
    <textarea id="scope" name="scope" rows={2} maxlength={1000}>
      {d.scope ?? ''}
    </textarea>
    <label for="delivery">Delivery</label>
    <textarea id="delivery" name="delivery" rows={2} maxlength={1000} required>
      {d.delivery ?? ''}
    </textarea>
    <label for="conditions">Conditions</label>
    <textarea id="conditions" name="conditions" rows={2} maxlength={1000} required>
      {d.conditions ?? ''}
    </textarea>
    <label for="expires_at">Offer expires (optional)</label>
    <input
      id="expires_at"
      name="expires_at"
      type="text"
      placeholder="2026-12-01T12:00:00Z"
      value={d.expires_at ?? ''}
    />
    <p class="hint">ISO 8601 with a time zone. Blank means the negotiation deadline.</p>
  </>
);

/** The terms of a submitted form as the API's `TermsIn`: blank quantity and scope are null, blank expiry is absent. */
export function termsFromForm(form: Record<string, unknown>): Record<string, unknown> {
  const terms: Record<string, unknown> = {
    price: { amount: field(form, 'price_amount'), currency: field(form, 'currency').toUpperCase() },
    quantity: field(form, 'quantity') === '' ? null : Number(field(form, 'quantity')),
    scope: field(form, 'scope') === '' ? null : field(form, 'scope'),
    delivery: field(form, 'delivery'),
    conditions: field(form, 'conditions'),
  };
  if (field(form, 'expires_at') !== '') terms.expires_at = field(form, 'expires_at');
  return terms;
}
