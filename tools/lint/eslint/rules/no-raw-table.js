const source = /^drizzle-orm\/pg-core($|\/)/;
const banned = new Set([
  'pgTable',
  'pgSchema',
  'pgEnum',
  'pgTableCreator',
  'timestamp',
  'serial',
  'smallserial',
  'bigserial',
]);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      table:
        '{{name}} は使えません。table は platform/db の tenantTable(共通 DB は controlTable)で、日時と主キーは列の部品(instant、idColumn など)で定義してください。',
    },
  },
  create(context) {
    /** @param {unknown} node */
    const fromPgCore = (node) => {
      const value = /** @type {{ value?: unknown } | null | undefined} */ (node)?.value;
      return typeof value === 'string' && source.test(value);
    };
    /** @param {import('estree').Node} node @param {string} name */
    const report = (node, name) => {
      context.report({ node, messageId: 'table', data: { name } });
    };
    /** @param {import('estree').Node} node @param {import('estree').Node} name */
    const check = (node, name) => {
      const value = name.type === 'Identifier' ? name.name : undefined;
      if (value !== undefined && banned.has(value)) report(node, value);
    };

    return {
      ImportDeclaration(node) {
        if (!fromPgCore(node.source)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') check(specifier, specifier.imported);
          else report(specifier, 'drizzle-orm/pg-core の名前空間の import');
        }
      },
      ExportNamedDeclaration(node) {
        if (!fromPgCore(node.source)) return;
        for (const specifier of node.specifiers) check(specifier, specifier.local);
      },
      ExportAllDeclaration(node) {
        if (fromPgCore(node.source)) report(node, 'drizzle-orm/pg-core の再 export');
      },
      ImportExpression(node) {
        if (fromPgCore(node.source)) report(node, 'drizzle-orm/pg-core の動的 import');
      },
    };
  },
};
