const honoSpecifier = /^(hono($|\/)|@hono\/)/;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { allow: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
    messages: {
      hono: '{{name}} はここでは import できません。route は features の routes.ts で defineRoute を使って定義してください。Hono を直接扱うのは apps/server/src/platform/http/ だけです(画面は hono/client のみ)。',
    },
  },
  create(context) {
    /** @type {unknown} */
    const raw = context.options[0];
    const options = /** @type {{ allow?: string[] } | undefined} */ (raw);
    const allow = new Set(options?.allow);

    /** @param {import('estree').Node & { source?: unknown }} node */
    const check = (node) => {
      const source = /** @type {{ value?: unknown } | null | undefined} */ (node.source);
      const name = source?.value;
      if (typeof name === 'string' && honoSpecifier.test(name) && !allow.has(name)) {
        context.report({ node, messageId: 'hono', data: { name } });
      }
    };

    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
    };
  },
};
