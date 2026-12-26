import { destructures, isGlobal, propertyName } from './ast.js';

const processModules = new Set(['process', 'node:process']);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      env: '環境変数はここで読めません。apps/server/src/platform/config/ に項目を足し、その値を引数で受け取ってください。',
    },
  },
  create(context) {
    /** `import p from 'node:process'` のように、process を指す名前 */
    const aliases = new Set(['process']);
    /** @type {import('estree').Node[]} */
    const candidates = [];

    /** @param {import('estree').Expression | import('estree').Super} node */
    const isProcess = (node) => [...aliases].some((name) => isGlobal(node, name));

    /** @param {import('estree').Node} node */
    const report = (node) => {
      context.report({ node, messageId: 'env' });
    };

    return {
      ImportDeclaration(node) {
        if (!processModules.has(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') aliases.add(specifier.local.name);
          else if (specifier.imported.type === 'Identifier') {
            if (specifier.imported.name === 'env') report(specifier);
            if (specifier.imported.name === 'default') aliases.add(specifier.local.name);
          }
        }
      },
      'ExportNamedDeclaration[source.value=/^(node:)?process$/] > ExportSpecifier[local.name="env"]':
        report,
      ImportExpression(node) {
        if (node.source.type === 'Literal' && processModules.has(String(node.source.value))) {
          report(node);
        }
      },
      MemberExpression(node) {
        candidates.push(node);
      },
      VariableDeclarator(node) {
        candidates.push(node);
      },
      'Program:exit'() {
        for (const node of candidates) {
          if (node.type === 'MemberExpression') {
            if (propertyName(node) === 'env' && isProcess(node.object)) report(node);
          } else if (node.type === 'VariableDeclarator') {
            if (node.init && destructures(node.id, 'env') && isProcess(node.init)) report(node);
          }
        }
      },
    };
  },
};
