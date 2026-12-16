import type { InboxAction, InboxEvent, InboxEventKind } from '../../model/events.js';
import { iso } from '../support/context.js';

/** The contracts `InboxEvent` shape. */
export interface InboxEventView {
  seq: number;
  id: string;
  kind: InboxEventKind;
  created_at: string;
  received_at: string | null;
  action: InboxAction | null;
  negotiation_id: string | null;
  version_no: number | null;
  service: Record<string, unknown>;
  untrusted?: Record<string, string>;
  requeue_of: string | null;
}

export function toInboxEventView(event: InboxEvent): InboxEventView {
  const view: InboxEventView = {
    seq: event.seq,
    id: event.id,
    kind: event.kind,
    created_at: iso(event.createdAt),
    received_at: event.receivedAt === null ? null : iso(event.receivedAt),
    action: event.action,
    negotiation_id: event.negotiationId,
    version_no: event.versionNo,
    service: event.payload.service,
    requeue_of: event.requeueOf,
  };
  if (event.payload.untrusted) view.untrusted = event.payload.untrusted;
  return view;
}
