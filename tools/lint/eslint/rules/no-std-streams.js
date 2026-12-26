import { destructures, isGlobal, propertyName } from './ast.js';

const processModules = new Set(['process', 'node:process']);
const streams = ['stdout', 'stderr'];

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      stream: 'process.stdout と process.stderr には直接書けません。ctx.log を使ってください。',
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
      context.report({ node, messageId: 'stream' });
    };

    return {
      ImportDeclaration(node) {
        if (!processModules.has(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') aliases.add(specifier.local.name);
          else if (specifier.imported.type === 'Identifier') {
            if (streams.includes(specifier.imported.name)) report(specifier);
            if (specifier.imported.name === 'default') aliases.add(specifier.local.name);
          }
        }
      },
      'ExportNamedDeclaration[source.value=/^(node:)?process$/] > ExportSpecifier[local.name=/^std(out|err)$/]':
        report,
      MemberExpression(node) {
        candidates.push(node);
      },
      VariableDeclarator(node) {
        candidates.push(node);
      },
      'Program:exit'() {
        for (const node of candidates) {
          if (node.type === 'MemberExpression') {
            if (streams.includes(propertyName(node) ?? '') && isProcess(node.object)) report(node);
          } else if (node.type === 'VariableDeclarator') {
            const { id, init } = node;
            if (init && isProcess(init) && streams.some((name) => destructures(id, name))) {
              report(node);
            }
          }
        }
      },
    };
  },
};
