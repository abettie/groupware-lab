import { destructures, isGlobal, propertyName } from './ast.js';

const childProcess = /^(node:)?child_process$/;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { allowChildProcess: { const: true } },
        required: ['allowChildProcess'],
        additionalProperties: false,
      },
    ],
    messages: {
      random:
        'Math.random は値を予測できます。node:crypto の randomBytes、randomInt、randomUUID を使ってください。',
      childProcess:
        'server では外部の command を実行できません(command injection を避けるため)。library を使ってください。',
    },
  },
  create(context) {
    /** @type {unknown} */
    const option = context.options[0];
    // 設定の形は schema が確かめる
    const childProcessAllowed = typeof option === 'object' && option !== null;
    /** @param {import('estree').Node & { source?: unknown }} node */
    const checkSource = (node) => {
      if (childProcessAllowed) return;
      const source = /** @type {{ value?: unknown } | null | undefined} */ (node.source);
      if (typeof source?.value === 'string' && childProcess.test(source.value)) {
        context.report({ node, messageId: 'childProcess' });
      }
    };

    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,
      TSImportType: checkSource,
      MemberExpression(node) {
        if (propertyName(node) === 'random' && isGlobal(node.object, 'Math')) {
          context.report({ node, messageId: 'random' });
        }
      },
      VariableDeclarator(node) {
        if (node.init && isGlobal(node.init, 'Math') && destructures(node.id, 'random')) {
          context.report({ node, messageId: 'random' });
        }
      },
    };
  },
};
