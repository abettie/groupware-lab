import { propertyName } from './ast.js';

const methods = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'all',
  'on',
  'route',
  'mount',
  'basePath',
]);

/**
 * @param {import('estree').Node | null} node
 * @returns {boolean}
 */
function isApiPath(node) {
  if (node?.type === 'Literal') return /^\/api($|\/)/.test(String(node.value));
  if (node?.type === 'TemplateLiteral') {
    return /^\/api($|\/)/.test(node.quasis[0]?.value.raw ?? '');
  }
  if (node?.type === 'ArrayExpression') {
    return node.elements.some((e) => e !== null && e.type !== 'SpreadElement' && isApiPath(e));
  }
  return false;
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      route:
        '/api の route を直接足せません。認証と検証を通すため、defineRoute で定義して createApp の routes に渡してください。',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || !methods.has(propertyName(callee) ?? '')) return;
        if (node.arguments.some((arg) => arg.type !== 'SpreadElement' && isApiPath(arg))) {
          context.report({ node, messageId: 'route' });
        }
      },
    };
  },
};
