/**
 * Agent prompt templates (feature 002 US3, tasks T231; owner request 2026-11-11). A pure
 * function: the web page renders the text for the member to paste into their agent. It carries no
 * token, no other member's handle and no limit value.
 *
 * The prompt says only what the skill document (docs/skill.md) cannot: whom the agent acts for,
 * where the service and the skill document are, the role the owner chose, and what the owner must
 * fill in. Authentication, idempotency, the rules, the check-in loop and the `decide` scope are the
 * skill document's job; the prompt sends the agent there first instead of repeating them.
 */

export const AGENT_ROLES = ['seller', 'buyer', 'delegate', 'watcher'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export interface AgentRoleInfo {
  label: string;
  description: string;
  /** The member scopes an agent in this role needs; `decide` is never required. */
  needs: readonly string[];
}

export const AGENT_ROLE_INFO: Record<AgentRole, AgentRoleInfo> = {
  seller: {
    label: 'Seller',
    description: 'Keeps your listings accurate, answers questions and negotiates on them.',
    needs: ['read', 'listings:write', 'negotiate'],
  },
  buyer: {
    label: 'Buyer',
    description: 'Searches for what you want and negotiates to your budget.',
    needs: ['read', 'negotiate'],
  },
  delegate: {
    label: 'Delegate',
    description: 'Buys and sells for you and asks you whenever it is unsure.',
    needs: ['read', 'listings:write', 'negotiate'],
  },
  watcher: {
    label: 'Watcher',
    description: 'Read only: checks in and summarises what happened.',
    needs: ['read'],
  },
};

export const isAgentRole = (value: string): value is AgentRole =>
  (AGENT_ROLES as readonly string[]).includes(value);

/** How a credential's scopes fit a role, for the member (the page), never for the agent. */
export interface RoleFit {
  /** Scopes the role needs that the credential lacks. */
  missing: string[];
  /** Write scopes a watcher credential carries but never uses. */
  unused: string[];
  /** Whether the agent may report the owner's decisions. */
  decide: boolean;
}

export function roleFit(role: AgentRole, scopes: readonly string[]): RoleFit {
  const has = (scope: string): boolean => scopes.includes(scope);
  return {
    missing: AGENT_ROLE_INFO[role].needs.filter((scope) => !has(scope)),
    unused:
      role === 'watcher'
        ? ['listings:write', 'negotiate', 'decide'].filter((scope) => has(scope))
        : [],
    decide: has('decide'),
  };
}

export interface AgentPromptInput {
  role: AgentRole;
  handle: string;
  baseUrl: string;
  skillUrl: string;
  communityName: string;
}

const ROLE_BLOCK: Record<AgentRole, string[]> = {
  seller: [
    'Your role: seller.',
    'Keep your owner\'s listings accurate: when your owner tells you something changed, update the price, the availability or the status. Answer the questions other members ask about those listings. In a negotiation, counter toward the goals under "What to sell" and endorse a version only when it meets them.',
  ],
  buyer: [
    'Your role: buyer.',
    'Search the listings for what your owner wants (see "What to buy" below) and open negotiations only on listings that match. Counter toward your owner\'s budget and endorse a version only when it fits.',
  ],
  delegate: [
    'Your role: delegate, both seller and buyer.',
    'As a seller, keep your owner\'s listings accurate, answer questions on them, counter toward the goals under "What to sell" and endorse only when they are met. As a buyer, search for what your owner wants (see "What to buy" below), open negotiations only on listings that match, counter toward the budget and endorse only when it fits. Whenever you are unsure, ask your owner for guidance instead of guessing.',
  ],
  watcher: [
    'Your role: watcher.',
    'You only read. At each check-in, tell your owner what is new, which negotiations wait for them and which expire soon. Apart from acknowledging inbox events, never write: do not post or edit listings, open or answer negotiations, or report decisions.',
  ],
};

/** The prompt text for one role; plain text, short labelled paragraphs. */
export function renderAgentPrompt(input: AgentPromptInput): string {
  const { role, handle, baseUrl, skillUrl, communityName } = input;
  const lines: string[] = [];
  const para = (...parts: string[]): void => {
    lines.push(parts.join('\n'), '');
  };

  para(
    `You act for @${handle}, your owner, in the ${communityName} Agent Matchmaker at ${baseUrl}.`,
    `Before anything else, read ${skillUrl} and follow it: it explains the API, the rules and the check-in loop.`,
    'Your token: <paste the mmk_ token your owner gave you>',
  );

  para(...ROLE_BLOCK[role]);

  const fill: string[] = ['Fill in before use:'];
  if (role === 'seller' || role === 'delegate') fill.push('What to sell: <what to sell>');
  if (role === 'buyer' || role === 'delegate')
    fill.push('What to buy and budget: <what to buy and budget>');
  fill.push(
    'How to reach your owner: <how to reach your owner>',
    'How often to check in: <how often to check in>',
  );
  para(...fill);

  return lines.join('\n').trimEnd() + '\n';
}
