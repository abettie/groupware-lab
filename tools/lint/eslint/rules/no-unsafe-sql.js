import { propertyName } from './ast.js';

const clock =
  /\b(now|clock_timestamp|statement_timestamp|transaction_timestamp|timeofday)\s*\(|\b(current_timestamp|localtimestamp|localtime|current_date|current_time)\b|'now'\s*::/i;
const session = /(^|;)\s*(begin|commit|rollback|set)\b/i;
// _xact_ の付く lock は、transaction の終了で外れる
const sessionLock = /\bpg_(try_)?advisory_lock(_shared)?\s*\(/i;

/**
 * set_config の呼び出しのうち、transaction の中だけ(第 3 引数が true)でないものがあるか。
 *
 * @param {string} text
 */
function setsSessionConfig(text) {
  return [...text.matchAll(/\bset_config\s*\(/gi)].some((match) => {
    const args = [''];
    let depth = 0;
    for (const char of text.slice(match.index + match[0].length)) {
      if (char === ')' && depth === 0) break;
      if (char === '(') depth++;
      if (char === ')') depth--;
      if (char === ',' && depth === 0) args.push('');
      else args.push((args.pop() ?? '') + char);
    }
    return args[2]?.trim().toLowerCase() !== 'true';
  });
}

/** @param {import('estree').Node | undefined} node */
const isText = (node) =>
  node?.type === 'TemplateLiteral' ||
  (node?.type === 'Literal' && typeof node.value === 'string') ||
  (node?.type === 'BinaryExpression' && node.operator === '+');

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
      text: 'execute に文字列は渡せません。値が SQL として解釈されないように、sql`…` を使ってください。',
      build: 'SQL を部品から組み立てられません。sql`…` を使ってください。',
      identifier: 'sql.identifier に渡せるのは、書いたとおりの文字列だけです。',
      setting:
        '接続に残る設定は、次の利用者に引き継がれます。set_config の第 3 引数は true にしてください。',
      lock: 'session の lock は接続に残ります。pg_advisory_xact_lock を使ってください。',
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

    // drizzle の SQL を直接作る class の名前。別名を足していく
    const builders = new Set(['SQL', 'StringChunk']);

    return {
      ImportSpecifier(node) {
        if (node.imported.type !== 'Identifier') return;
        if (node.imported.name === 'sql') names.add(node.local.name);
        if (builders.has(node.imported.name)) builders.add(node.local.name);
      },
      NewExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'MemberExpression'
            ? propertyName(callee)
            : callee.type === 'Identifier'
              ? callee.name
              : undefined;
        if (name !== undefined && builders.has(name)) context.report({ node, messageId: 'build' });
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = propertyName(callee);
        const [first] = node.arguments;
        if (method === 'execute' && first?.type !== 'SpreadElement' && isText(first)) {
          context.report({ node, messageId: 'text' });
        }
        const literal = first?.type === 'Literal' && typeof first.value === 'string';
        if (method === 'identifier' && callee.object.type !== 'Super' && isSql(callee.object)) {
          if (!literal) context.report({ node, messageId: 'identifier' });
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
        if (sessionLock.test(text)) context.report({ node, messageId: 'lock' });
        if (setsSessionConfig(text)) context.report({ node, messageId: 'setting' });
      },
    };
  },
};
