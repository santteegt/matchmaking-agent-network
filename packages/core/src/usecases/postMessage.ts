import type { DomainError } from '../errors.js';
import { err, insufficientScope } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { MessageKind } from '../model/negotiation.js';
import type { UnitOfWork } from '../ports/repository.js';
import { checkMemberText } from '../rules/textHygiene.js';
import { transition } from '../rules/transitions.js';
import type { MessageView } from './mappers/negotiation.js';
import { toMessageView } from './mappers/negotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, memberIdOf } from './support/context.js';
import { guardParticipantOp } from './support/negotiationGuards.js';
import { notify, otherParticipant } from './support/notify.js';

/** The contracts `MessageCreate` body. */
export interface PostMessageInput {
  kind?: MessageKind;
  body: string;
}

/**
 * A free-text message or question (T6, FR-017): allowed in `open`, `negotiating`,
 * `needs_guidance` and `provisional`; never changes negotiation state; `message.posted` or
 * `question.asked` goes to the other side only, with the body in `untrusted`.
 */
export function postMessage(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: PostMessageInput,
  ctx: UseCaseContext,
): MessageView | DomainError {
  if (!actor.scopes.includes('negotiate')) {
    return insufficientScope('This operation requires the negotiate scope');
  }
  const memberId = memberIdOf(actor);
  const kind: MessageKind = input.kind ?? 'message';
  const guarded = guardParticipantOp(uow, actor, negotiationId, kind, ctx);
  if (guarded instanceof Error) return guarded;
  const n = guarded;
  const text = checkMemberText([['body', input.body, 'multi_line']]);
  if (text) return text;
  const t = transition({ status: n.status, op: kind, ctx: {} });
  if (!t.ok) return err(t.code, undefined, { status: t.status });

  const message = uow.negotiations.insertMessage({
    id: ctx.deps.ids.ulid(),
    negotiationId: n.id,
    authorMemberId: memberId,
    credentialId: actor.credentialId ?? '',
    kind,
    body: input.body,
    createdAt: ctx.now,
  });
  const authorHandle = handleOf(uow, memberId);
  notify(
    uow,
    n,
    otherParticipant(n, memberId),
    {
      kind: kind === 'question' ? 'question.asked' : 'message.posted',
      service: { message_id: message.id, message_kind: kind },
      untrusted: { author_handle: authorHandle, body: message.body },
    },
    ctx,
  );
  audit(uow, ctx, {
    actor,
    action: kind === 'question' ? 'question.ask' : 'message.post',
    subjectKind: 'message',
    subjectId: message.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, kind },
  });
  return toMessageView(message, authorHandle);
}
