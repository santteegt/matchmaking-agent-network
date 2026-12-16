/** The relative proposal rules of the guard stage (feature 003, D2a to D2c). */
export const PROPOSAL_GUARD_RULES = ['currency', 'unchanged_terms', 'price_movement'] as const;
export type ProposalGuardRule = (typeof PROPOSAL_GUARD_RULES)[number];
