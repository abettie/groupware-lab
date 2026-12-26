// no-console が見ない、console の取り出し方を止める
const moduleName = /^(node:)?console$/;
const globals = new Set(['globalThis', 'global', 'window', 'self']);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      console:
        'console は使えません。server は ctx.log(entry は createLogger)、画面は shared/ui の report を使ってください。',
    },
  },
  create(context) {
    /** @param {import('estree').Node & { source?: unknown }} node */
    const source = (node) => {
      const value = /** @type {{ value?: unknown } | null | undefined} */ (node.source)?.value;
      if (typeof value === 'string' && moduleName.test(value)) {
        context.report({ node, messageId: 'console' });
      }
    };
    /** @param {import('estree').Node} node */
    const name = (node) =>
      node.type === 'Identifier' ? node.name : node.type === 'Literal' ? node.value : undefined;

    return {
      ImportDeclaration: source,
      ExportNamedDeclaration: source,
      ExportAllDeclaration: source,
      ImportExpression: source,
      MemberExpression(node) {
        const object = name(node.object);
        if (globals.has(String(object)) && name(node.property) === 'console') {
          context.report({ node, messageId: 'console' });
        }
      },
      VariableDeclarator({ id, init }) {
        if (!init || !globals.has(String(name(init))) || id.type !== 'ObjectPattern') return;
        for (const property of id.properties) {
          if (property.type === 'Property' && name(property.key) === 'console') {
            context.report({ node: property, messageId: 'console' });
          }
        }
      },
    };
  },
};
