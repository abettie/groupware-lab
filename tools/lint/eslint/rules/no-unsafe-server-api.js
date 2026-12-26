import { destructures, isGlobal, propertyName } from './ast.js';

const childProcess = /^(node:)?child_process$/;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      random:
        'Math.random は値を予測できます。node:crypto の randomBytes、randomInt、randomUUID を使ってください。',
      childProcess:
        'server では外部の command を実行できません(command injection を避けるため)。library を使ってください。',
    },
  },
  create(context) {
    /** @param {import('estree').Node & { source?: unknown }} node */
    const checkSource = (node) => {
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
