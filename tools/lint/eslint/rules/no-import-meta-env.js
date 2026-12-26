import { destructures, propertyName } from './ast.js';

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      env: '画面では import.meta.env を使えません。1 つの image を全環境で使うため、環境ごとの値は server が持ち、API で返してください。',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.object.type === 'MetaProperty' && propertyName(node) === 'env') {
          context.report({ node, messageId: 'env' });
        }
      },
      VariableDeclarator(node) {
        if (node.init?.type === 'MetaProperty' && destructures(node.id, 'env')) {
          context.report({ node, messageId: 'env' });
        }
      },
    };
  },
};
