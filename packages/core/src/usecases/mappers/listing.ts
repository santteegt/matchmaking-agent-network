import type { Listing, ListingKind, ListingSide, ListingStatus } from '../../model/listing.js';
import { iso } from '../support/context.js';

/** The contracts `Listing` shape (snake_case JSON); member text only inside `untrusted` (R9). */
export interface ListingView {
  id: string;
  owner_handle: string;
  side: ListingSide;
  kind: ListingKind;
  tags: string[];
  price: { amount: string; currency: string } | null;
  availability: number | null;
  status: ListingStatus;
  link_url: string | null;
  on_behalf_of: null;
  created_at: string;
  untrusted: {
    author_handle: string;
    title: string;
    description: string;
    price_note: string | null;
  };
}

export function toListingView(listing: Listing, ownerHandle: string): ListingView {
  return {
    id: listing.id,
    owner_handle: ownerHandle,
    side: listing.side,
    kind: listing.kind,
    tags: [...listing.tags],
    price:
      listing.priceAmount !== null && listing.currency !== null
        ? { amount: listing.priceAmount, currency: listing.currency }
        : null,
    availability: listing.availabilityRemaining,
    status: listing.status,
    link_url: listing.linkUrl,
    on_behalf_of: null,
    created_at: iso(listing.createdAt),
    untrusted: {
      author_handle: ownerHandle,
      title: listing.title,
      description: listing.description,
      price_note: listing.priceNote,
    },
  };
}
