import { isGlobal, propertyName } from './ast.js';

const localMethods = new Set([
  'getFullYear',
  'getMonth',
  'getDate',
  'getDay',
  'getHours',
  'getMinutes',
  'getTimezoneOffset',
  'setFullYear',
  'setMonth',
  'setDate',
  'setHours',
  'setMinutes',
  'toDateString',
  'toTimeString',
  'toLocaleDateString',
  'toLocaleTimeString',
]);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      local:
        '{{name}} は実行環境の timezone で結果が変わります。packages/contract/src/common/datetime の関数を使ってください(なければ、そこに追加します)。',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        const name = propertyName(node);
        if (name === undefined) return;
        // toLocaleString は数値にも使うため、Date と分かる場合だけ止める
        const dateToLocaleString =
          name === 'toLocaleString' &&
          node.object.type === 'NewExpression' &&
          isGlobal(node.object.callee, 'Date');
        if (localMethods.has(name) || dateToLocaleString) {
          context.report({ node, messageId: 'local', data: { name } });
        }
      },
      NewExpression(node) {
        const args = node.arguments;
        if (
          isGlobal(node.callee, 'Date') &&
          (args.length > 1 || args.some((arg) => arg.type === 'SpreadElement'))
        ) {
          context.report({ node, messageId: 'local', data: { name: 'new Date(年, 月, …)' } });
        }
      },
    };
  },
};
