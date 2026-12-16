/**
 * Realistic listings for a builders' guild, used by the pilot dry run (T129). Every listing carries
 * the `dry-run` tag and the run tag, added by the caller. Prices are USD.
 */
export type Owner = 'sa' | 'sb' | 'ba' | 'web' | 'sbweb';

export interface ListingSpec {
  key: string;
  owner: Owner;
  /** `api`: through the owner's agent credential; `web`: through the member's web page. */
  via: 'api' | 'web';
  side: 'offer' | 'want';
  kind: 'product' | 'service';
  title: string;
  description: string;
  tags: string[];
  amount: string;
  availability: number | null;
}

export const LISTINGS: ListingSpec[] = [
  {
    key: 'hoodie',
    owner: 'sa',
    via: 'api',
    side: 'offer',
    kind: 'product',
    title: 'Guild hoodie, embroidered, sizes S to XL',
    description:
      'Heavyweight hoodie with the guild crest embroidered on the chest. Pick up at the next meetup or ship at cost.',
    tags: ['merch', 'guild', 'apparel'],
    amount: '80.00',
    availability: 5,
  },
  {
    key: 'review',
    owner: 'sa',
    via: 'api',
    side: 'offer',
    kind: 'service',
    title: 'Smart-contract review, up to 500 lines of Solidity',
    description:
      'Manual review with a written report: access control, reentrancy, upgrade paths. Two business days.',
    tags: ['smart-contracts', 'security', 'audit'],
    amount: '450.00',
    availability: 3,
  },
  {
    key: 'logo',
    owner: 'sa',
    via: 'api',
    side: 'offer',
    kind: 'service',
    title: 'Logo sprint: three directions in five days',
    description:
      'A small brand sprint for a new project: three logo directions, one revision round, vector files.',
    tags: ['design', 'branding'],
    amount: '600.00',
    availability: 2,
  },
  {
    key: 'pins',
    owner: 'sa',
    via: 'api',
    side: 'offer',
    kind: 'product',
    title: 'Guild enamel pin set, five pins',
    description: 'Hard enamel pins, gold plating, in a card sleeve. Limited run.',
    tags: ['merch', 'guild'],
    amount: '18.00',
    availability: 40,
  },
  {
    key: 'frontend-audit',
    owner: 'sb',
    via: 'api',
    side: 'offer',
    kind: 'service',
    title: 'Frontend performance audit for React and Next.js apps',
    description:
      'Bundle analysis, rendering profile and a prioritised fix list. Includes a one hour walkthrough call.',
    tags: ['frontend', 'audit', 'performance'],
    amount: '700.00',
    availability: 2,
  },
  {
    key: 'ticket',
    owner: 'sb',
    via: 'api',
    side: 'offer',
    kind: 'product',
    title: 'Conference ticket, transferable, full access',
    description:
      'Full access ticket to a builders conference in February. Transfer through the organiser.',
    tags: ['events', 'tickets'],
    amount: '350.00',
    availability: 2,
  },
  {
    key: 'writing',
    owner: 'sb',
    via: 'api',
    side: 'offer',
    kind: 'service',
    title: 'Technical writing: a 1500-word explainer',
    description:
      'A clear explainer for developers, with diagrams if needed. One revision included.',
    tags: ['writing', 'docs'],
    amount: '220.00',
    availability: 4,
  },
  {
    key: 'want-audit',
    owner: 'ba',
    via: 'api',
    side: 'want',
    kind: 'service',
    title: 'Looking for a frontend audit of a Next.js dApp',
    description:
      'Mid-size dApp, wallet connect and a dashboard. Budget is flexible for a good report.',
    tags: ['frontend', 'audit'],
    amount: '500.00',
    availability: null,
  },
  {
    key: 'want-wallet',
    owner: 'ba',
    via: 'api',
    side: 'want',
    kind: 'product',
    title: 'Wanted: a sealed hardware wallet',
    description: 'Looking for one sealed hardware wallet, any major brand, pickup preferred.',
    tags: ['hardware', 'wallets'],
    amount: '60.00',
    availability: 1,
  },
  {
    key: 'discord-bot',
    owner: 'web',
    via: 'web',
    side: 'offer',
    kind: 'service',
    title: 'Discord bot setup for guild onboarding',
    description: 'Role assignment, a welcome flow and a quest board bot, deployed on your server.',
    tags: ['discord', 'automation'],
    amount: '120.00',
    availability: 5,
  },
  {
    key: 'want-figma',
    owner: 'web',
    via: 'web',
    side: 'want',
    kind: 'service',
    title: 'Need help building a Figma design system',
    description: 'Tokens, components and a short handover. We have brand colours and a type scale.',
    tags: ['design', 'figma'],
    amount: '300.00',
    availability: null,
  },
  {
    key: 'stickers',
    owner: 'sbweb',
    via: 'web',
    side: 'offer',
    kind: 'product',
    title: 'Guild sticker pack, ten vinyl stickers',
    description:
      'Weatherproof vinyl stickers with the guild marks. Free shipping inside the region.',
    tags: ['merch', 'guild'],
    amount: '8.00',
    availability: 100,
  },
];
