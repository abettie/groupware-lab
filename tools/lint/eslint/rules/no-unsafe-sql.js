import { propertyName } from './ast.js';

const clock =
  /\b(now|clock_timestamp|statement_timestamp|transaction_timestamp|timeofday)\s*\(|\b(current_timestamp|localtimestamp|localtime|current_date|current_time)\b|'now'\s*::/i;
const session =
  /(^|;)\s*(begin|commit|rollback|set|start|reset|listen|prepare|declare|alter|discard)\b/i;
const drizzle = /^drizzle-orm($|\/)/;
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

/**
 * SQL の comment を空白にする。引用符の中はそのまま残す。
 *
 * @param {string} text
 */
function withoutComments(text) {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const [char = '', next = ''] = [text[i], text[i + 1]];
    if (char === "'" || char === '"') {
      const end = text.indexOf(char, i + 1);
      const stop = end === -1 ? text.length : end;
      result += text.slice(i, stop + 1);
      i = stop;
    } else if (char === '-' && next === '-') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
      result += ' ';
    } else if (char === '/' && next === '*') {
      // PostgreSQL の comment は入れ子にできる
      let depth = 1;
      for (i += 2; i < text.length && depth > 0; i++) {
        if (text[i] === '/' && text[i + 1] === '*') depth++;
        else if (text[i] === '*' && text[i + 1] === '/') depth--;
        else continue;
        i++;
      }
      i--;
      result += ' ';
    } else {
      result += char;
    }
  }
  return result;
}

/** @param {import('estree').Node | undefined} node */
const isText = (node) =>
  node?.type === 'TemplateLiteral' ||
  (node?.type === 'Literal' && typeof node.value === 'string') ||
  (node?.type === 'BinaryExpression' && node.operator === '+');

/**
 * ESLint が付ける parent を返す。TypeScript の構文の node も、ここで読む。
 *
 * @param {unknown} node
 */
const parentOf = (node) =>
  /** @type {{ parent: import('estree').Node & { tag?: unknown, type: string } }} */ (node).parent;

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
      usage:
        'sql は、tag(sql`…`)、sql.join、sql.identifier、sql.empty だけで使ってください。ほかの使い方は、文字列がそのまま SQL になることがあります。',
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

    /** @type {import('eslint').Scope.Variable[]} */
    const sqlVariables = [];
    /** @type {import('eslint').Scope.Variable[]} */
    const namespaces = [];

    /** @param {unknown} node sql を指す式 */
    const checkUse = (node) => {
      const parent = parentOf(node);
      if (parent.type === 'TaggedTemplateExpression' && parent.tag === node) return;
      // TSTypeQuery は estree の型にない
      if (/** @type {string} */ (parent.type) === 'TSTypeQuery') return;
      const name =
        parent.type === 'MemberExpression' && parent.object === node && !parent.computed
          ? propertyName(parent)
          : undefined;
      const call = parentOf(parent);
      if (call.type === 'CallExpression' && call.callee === parent) {
        if (name === 'join' || name === 'empty') return;
        if (name === 'identifier') {
          const [first] = call.arguments;
          if (first?.type !== 'Literal' || typeof first.value !== 'string') {
            context.report({ node: call, messageId: 'identifier' });
          }
          return;
        }
      }
      context.report({ node: parent, messageId: name === 'raw' ? 'raw' : 'usage' });
    };

    /** @param {import('estree').Node & { source?: unknown }} node */
    const fromDrizzle = (node) => {
      const value = /** @type {{ value?: unknown } | null | undefined} */ (node.source)?.value;
      return typeof value === 'string' && drizzle.test(value);
    };

    return {
      ImportDeclaration(node) {
        if (!fromDrizzle(node)) return;
        for (const specifier of node.specifiers) {
          const variables = context.sourceCode.getDeclaredVariables(specifier);
          if (specifier.type !== 'ImportSpecifier') namespaces.push(...variables);
          else if (specifier.imported.type === 'Identifier') {
            const { name } = specifier.imported;
            if (name === 'sql') {
              names.add(specifier.local.name);
              sqlVariables.push(...variables);
            }
            if (builders.has(name)) builders.add(specifier.local.name);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!fromDrizzle(node)) return;
        for (const specifier of node.specifiers) {
          if (specifier.local.type === 'Identifier' && specifier.local.name === 'sql') {
            context.report({ node: specifier, messageId: 'usage' });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (fromDrizzle(node)) context.report({ node, messageId: 'usage' });
      },
      ImportExpression(node) {
        if (fromDrizzle(node)) context.report({ node, messageId: 'usage' });
      },
      'Program:exit'() {
        for (const { identifier } of sqlVariables.flatMap((variable) => variable.references)) {
          checkUse(identifier);
        }
        for (const { identifier } of namespaces.flatMap((variable) => variable.references)) {
          const parent = parentOf(identifier);
          // namespace は property で読むだけにする。ほかの使い方は、sql を追えなくなる
          if (parent.type === 'MemberExpression' && !parent.computed) {
            if (propertyName(parent) === 'sql') checkUse(parent);
          } else if (!['TSQualifiedName', 'TSTypeQuery'].includes(parent.type)) {
            context.report({ node: parent, messageId: 'usage' });
          }
        }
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
      },
      MemberExpression(node) {
        const name = propertyName(node);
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
        const text = withoutComments(
          node.quasi.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' ? '),
        );
        if (!allowNow && clock.test(text)) context.report({ node, messageId: 'now' });
        if (session.test(text)) context.report({ node, messageId: 'session' });
        if (sessionLock.test(text)) context.report({ node, messageId: 'lock' });
        if (setsSessionConfig(text)) context.report({ node, messageId: 'setting' });
      },
    };
  },
};
