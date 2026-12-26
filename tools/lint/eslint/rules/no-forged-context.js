const protectedTypes = new Set([
  'TenantContext',
  'UserContext',
  'ControlContext',
  'SystemContext',
  'TenantDb',
  'TenantTx',
  'ControlDb',
  'ControlTx',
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

    /** @param {import('estree').Node} node */
    const check = (node) => {
      const { typeAnnotation } = /** @type {{ typeAnnotation?: unknown }} */ (
        /** @type {unknown} */ (node)
      );
      const name = referencedNames(typeAnnotation).find((n) => names.has(n));
      if (name !== undefined) context.report({ node, messageId: 'forged', data: { name } });
    };

    return {
      ImportSpecifier(node) {
        if (node.imported.type === 'Identifier' && protectedTypes.has(node.imported.name)) {
          names.add(node.local.name);
        }
      },
      TSAsExpression: check,
      TSTypeAssertion: check,
    };
  },
};
