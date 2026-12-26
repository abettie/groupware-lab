import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';

/** 画面の部品を直接使うと、shared/ui でそろえた規則(幅、読み上げ、日本時間)が崩れるもの */
const sharedOnly = [
  {
    regex: '^@mantine/dates(/|$)',
    message: 'shared/ui の DateField、DateTimeField、MonthField を使ってください。',
  },
  {
    regex: '^@mantine/form(/|$)',
    message: 'shared/ui の useAppForm と AppForm を使ってください。',
  },
  {
    regex: '^@mantine/notifications(/|$)',
    message:
      'shared/ui の notifySuccess か、AppForm と ConfirmDialog の successMessage を使ってください。',
  },
  {
    regex: '^dayjs(/|$)',
    message: '日時の変換と表示は packages/contract/common/datetime を使ってください。',
  },
];

export default defineConfig(
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    rules: {
      'local/no-import-meta-env': 'error',
      'local/restrict-hono-imports': ['error', { allow: ['hono/client'] }],
    },
  },
  {
    files: [
      'apps/web/src/features/**',
      'apps/web/src/app/**',
      'apps/web/src/app.tsx',
      'apps/web/src/main.tsx',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@mantine/core',
              importNames: [
                'Modal',
                'ModalRoot',
                'ModalBase',
                'Drawer',
                'DrawerRoot',
                'MantineProvider',
                'InlineStyles',
              ],
              message:
                'shared/ui の Dialog、ConfirmDialog、UiProvider を使ってください。メニューは shared/layout にあります。',
            },
          ],
          patterns: sharedOnly,
        },
      ],
      // no-restricted-imports は動的な import を調べない。selector の中の `/` は \u002F で書く
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportExpression > Literal[value=/^(@mantine\\u002F(core|dates|form|notifications)|dayjs)($|\\u002F)/]',
          message: '共通部品は shared/ui と shared/layout から静的に import してください。',
        },
      ],
    },
  },
);
