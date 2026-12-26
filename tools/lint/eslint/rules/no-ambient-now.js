import { isGlobal, propertyName } from './ast.js';

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      now: '現在時刻を直接取得できません。ctx.now を使ってください(テストで時刻を固定できるようにするため)。',
    },
  },
  create(context) {
    /** @param {import('estree').Node} node */
    const report = (node) => {
      context.report({ node, messageId: 'now' });
    };

    return {
      NewExpression(node) {
        if (isGlobal(node.callee, 'Date') && node.arguments.length === 0) report(node);
      },
      // new を付けない Date() は、引数にかかわらず現在時刻を返す
      CallExpression(node) {
        if (node.callee.type !== 'Super' && isGlobal(node.callee, 'Date')) report(node);
      },
      MemberExpression(node) {
        if (propertyName(node) === 'now' && isGlobal(node.object, 'Date')) report(node);
      },
    };
  },
};
