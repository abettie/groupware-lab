/** 自分の schema/ の中の file */
const own = /^\.\/(?!.*\.\.)/;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      reexport:
        'schema の file から、ほかの file の table を公開できません(部品の境界を迂回できます)。使う側が定義の file を直接 import してください。',
    },
  },
  create(context) {
    // schema/index.ts だけは、自分の directory の file をまとめてよい
    const barrel = /[\\/]schema[\\/]index\.ts$/.test(context.filename);
    const allowed = (/** @type {unknown} */ source) =>
      barrel && typeof source === 'string' && own.test(source);
    /** 公開してはいけない import の名前 */
    const imported = new Set();

    /**
     * @param {import('estree').Node} node
     * @param {import('estree').Node | null | undefined} value
     */
    const check = (node, value) => {
      let target = value;
      while (target?.type === 'MemberExpression') {
        target = /** @type {import('estree').Expression} */ (target.object);
      }
      if (target?.type === 'Identifier' && imported.has(target.name)) {
        context.report({ node, messageId: 'reexport' });
      }
    };

    return {
      ImportDeclaration(node) {
        if (allowed(node.source.value)) return;
        for (const specifier of node.specifiers) imported.add(specifier.local.name);
      },
      ExportAllDeclaration(node) {
        if (!allowed(node.source.value)) context.report({ node, messageId: 'reexport' });
      },
      ExportDefaultDeclaration(node) {
        check(node, /** @type {import('estree').Node} */ (node.declaration));
      },
      'Program:exit'(program) {
        for (const node of program.body) {
          if (node.type !== 'ExportNamedDeclaration') continue;
          // 型だけの公開は、値を渡さない
          if (/** @type {{ exportKind?: string }} */ (node).exportKind === 'type') continue;
          if (node.source) {
            if (!allowed(node.source.value)) context.report({ node, messageId: 'reexport' });
            continue;
          }
          for (const specifier of node.specifiers) check(node, specifier.local);
          if (node.declaration?.type === 'VariableDeclaration') {
            for (const { init } of node.declaration.declarations) check(node, init);
          }
        }
      },
    };
  },
};
