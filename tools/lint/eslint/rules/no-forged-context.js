const protectedTypes = new Set([
  'TenantContext',
  'UserContext',
  'ControlContext',
  'SystemContext',
  'TenantDb',
  'TenantTx',
  'ControlDb',
  'ControlTx',
  'AuthenticatedUser',
]);

/**
 * 型の中で参照している名前を集める。
 *
 * @param {unknown} node
 * @returns {string[]}
 */
function referencedNames(node) {
  if (Array.isArray(node)) return node.flatMap(referencedNames);
  if (typeof node !== 'object' || node === null || !('type' in node)) return [];
  const typed = /** @type {Record<string, unknown>} */ (node);
  const own = [];
  if (typed['type'] === 'TSTypeReference' || typed['type'] === 'TSImportType') {
    const name = /** @type {{ name?: string, right?: { name?: string } } | undefined} */ (
      typed['typeName'] ?? typed['qualifier']
    );
    const last = name?.right?.name ?? name?.name;
    if (last !== undefined) own.push(last);
  }
  if (typed['type'] === 'TSInterfaceHeritage') {
    const { name } = /** @type {{ name?: string }} */ (typed['expression']);
    if (name !== undefined) own.push(name);
  }
  const children = Object.entries(typed).filter(([key]) => key !== 'parent');
  return [...own, ...children.flatMap(([, child]) => referencedNames(child))];
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      forged:
        '{{name}} を型の指定で作れません。context と DB は platform/tenant と platform/db だけが作ります。引数で受け取ってください。',
    },
  },
  create(context) {
    const names = new Set(protectedTypes);
    /** @type {{ name: string, references: string[] }[]} */
    const declarations = [];
    /** @type {{ node: import('estree').Node, references: string[] }[]} */
    const assertions = [];

    /** @param {import('estree').Node} node */
    const assertion = (node) => {
      const { typeAnnotation } = /** @type {{ typeAnnotation?: unknown }} */ (
        /** @type {unknown} */ (node)
      );
      assertions.push({ node, references: referencedNames(typeAnnotation) });
    };
    /** @param {unknown} node 型の別名か interface */
    const declaration = (node) => {
      const typed = /** @type {{ id: { name: string } } & Record<string, unknown>} */ (node);
      const body = [typed['typeAnnotation'], typed['extends']];
      declarations.push({ name: typed.id.name, references: referencedNames(body) });
    };

    return {
      ImportSpecifier(node) {
        if (node.imported.type === 'Identifier' && protectedTypes.has(node.imported.name)) {
          names.add(node.local.name);
        }
      },
      TSTypeAliasDeclaration: declaration,
      TSInterfaceDeclaration: declaration,
      TSAsExpression: assertion,
      TSTypeAssertion: assertion,
      // 別名は使う場所より後でも書けるので、最後にまとめて調べる
      'Program:exit'() {
        for (let size = 0; size !== names.size;) {
          size = names.size;
          for (const { name, references } of declarations) {
            if (references.some((n) => names.has(n))) names.add(name);
          }
        }
        for (const { node, references } of assertions) {
          const name = references.find((n) => names.has(n));
          if (name !== undefined) context.report({ node, messageId: 'forged', data: { name } });
        }
      },
    };
  },
};
