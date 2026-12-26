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

/**
 * 元の型の名前を書かずに、どの型にもできる書き方かどうか。
 *
 * @param {unknown} type
 * @returns {boolean}
 */
function isIndirect(type) {
  const node = /** @type {Record<string, unknown> | undefined} */ (type);
  if (node?.['type'] === 'TSNeverKeyword' || node?.['type'] === 'TSTypeQuery') return true;
  if (node?.['type'] === 'TSIndexedAccessType') {
    return referencedNames(node['objectType']).includes('Parameters');
  }
  const typeName = /** @type {{ name?: string } | undefined} */ (node?.['typeName']);
  return node?.['type'] === 'TSTypeReference' && typeName?.name === 'Parameters';
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      forged:
        '{{name}} を型の指定で作れません。context と DB は platform/tenant と platform/db だけが作ります。引数で受け取ってください。',
      indirect:
        'as never、as typeof、as Parameters<…> は、context や DB も偽れるため使えません。型は名前で書いてください。',
    },
  },
  create(context) {
    const names = new Set(protectedTypes);
    /** @type {{ name: string, references: string[], type: unknown }[]} */
    const declarations = [];
    /** @type {{ node: import('estree').Node, references: string[], type: unknown }[]} */
    const assertions = [];
    /** isIndirect な型の別名 */
    const indirect = new Set();

    /** @param {import('estree').Node} node */
    const assertion = (node) => {
      const { typeAnnotation } = /** @type {{ typeAnnotation?: unknown }} */ (
        /** @type {unknown} */ (node)
      );
      const references = referencedNames(typeAnnotation);
      assertions.push({ node, references, type: typeAnnotation });
    };
    /** @param {unknown} node 型の別名か interface */
    const declaration = (node) => {
      const typed = /** @type {{ id: { name: string } } & Record<string, unknown>} */ (node);
      const body = [typed['typeAnnotation'], typed['extends']];
      const references = referencedNames(body);
      declarations.push({ name: typed.id.name, references, type: typed['typeAnnotation'] });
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
        for (let size = -1; size !== names.size + indirect.size;) {
          size = names.size + indirect.size;
          for (const { name, references, type } of declarations) {
            if (references.some((n) => names.has(n))) names.add(name);
            if (isIndirect(type) || references.some((n) => indirect.has(n))) indirect.add(name);
          }
        }
        for (const { node, references, type } of assertions) {
          const name = references.find((n) => names.has(n));
          if (name !== undefined) context.report({ node, messageId: 'forged', data: { name } });
          else if (isIndirect(type) || references.some((n) => indirect.has(n))) {
            context.report({ node, messageId: 'indirect' });
          }
        }
      },
    };
  },
};
