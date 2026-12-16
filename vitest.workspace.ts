import { defineWorkspace } from 'vitest/config';

export default defineWorkspace([
  {
    test: {
      name: 'unit',
      include: ['tests/unit/**/*.test.ts', 'packages/*/src/**/*.test.ts'],
    },
  },
  {
    test: {
      name: 'integration',
      include: ['tests/integration/**/*.test.ts'],
    },
  },
  {
    test: {
      name: 'acceptance',
      include: ['tests/acceptance/**/*.test.ts'],
      pool: 'forks',
    },
  },
]);
