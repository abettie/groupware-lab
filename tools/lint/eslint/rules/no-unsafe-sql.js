import { propertyName } from './ast.js';

const clock =
  /\b(now|clock_timestamp|statement_timestamp|transaction_timestamp|timeofday)\s*\(|\b(current_timestamp|localtimestamp|localtime|current_date|current_time)\b|'now'\s*::/i;
const session = /(^|;)\s*(begin|commit|rollback|set)\b/i;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { allowNow: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      raw: 'sql.raw は値をそのまま SQL にします。sql`…` の埋め込みを使ってください。',
      now: 'DB の現在時刻は使えません。ctx.now を渡してください(列の既定値は platform/db の列の部品を使います)。',
      session:
        'transaction の開始と終了、session の設定は SQL で書けません。db.transaction を使ってください。',
    },
  },
  create(context) {
    /** @type {unknown} */
    const option = context.options[0];
    const allowNow = /** @type {{ allowNow?: boolean } | undefined} */ (option)?.allowNow;
    // drizzle の sql を指す名前。別名を足していく
    const names = new Set(['sql']);

    /** @param {import('estree').Node} node */
    const isSql = (node) =>
      (node.type === 'Identifier' && names.has(node.name)) ||
      (node.type === 'MemberExpression' && propertyName(node) === 'sql');

    return {
      ImportSpecifier(node) {
        if (node.imported.type === 'Identifier' && node.imported.name === 'sql') {
          names.add(node.local.name);
        }
      },
      VariableDeclarator(node) {
        const { id, init } = node;
        if (!init || !isSql(init)) return;
        if (id.type === 'Identifier') names.add(id.name);
        const takesRaw =
          id.type === 'ObjectPattern' &&
          id.properties.some(
            (p) =>
              p.type === 'RestElement' || (p.key.type === 'Identifier' && p.key.name === 'raw'),
          );
        if (takesRaw) context.report({ node, messageId: 'raw' });
      },
      MemberExpression(node) {
        const name = propertyName(node);
        if (name === 'raw' && node.object.type !== 'Super' && isSql(node.object)) {
          context.report({ node, messageId: 'raw' });
        }
        if (
          name === '$onUpdate' ||
          name === '$onUpdateFn' ||
          (name === 'defaultNow' && !allowNow)
        ) {
          context.report({ node, messageId: 'now' });
        }
      },
      TaggedTemplateExpression(node) {
        if (!isSql(node.tag)) return;
        const text = node.quasi.quasis.map((quasi) => quasi.value.raw).join(' ? ');
        if (!allowNow && clock.test(text)) context.report({ node, messageId: 'now' });
        if (session.test(text)) context.report({ node, messageId: 'session' });
      },
    };
  },
};
