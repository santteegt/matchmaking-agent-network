import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const coreForbidden = [
  'hono',
  'hono/*',
  '@hono/*',
  'drizzle-orm',
  'drizzle-orm/*',
  'better-sqlite3',
  'jose',
  'nodemailer',
  'pino',
  'node:*',
  '@mm/db',
  '@mm/service',
  '@mm/contracts',
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'data/**',
      'apps/service/static/**',
      'docs/skill.md',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: coreForbidden,
              message:
                'packages/core may import only zod and its own files (constitution III); inject adapters through ports.',
            },
          ],
        },
      ],
    },
  },
);
