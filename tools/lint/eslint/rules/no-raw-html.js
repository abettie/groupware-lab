import { isGlobal, propertyName } from './ast.js';

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      html: '{{name}} は XSS の原因になるため使えません。文字列は React の要素として描画してください。',
    },
  },
  create(context) {
    /**
     * @param {import('estree').Node} node
     * @param {string} name
     */
    const report = (node, name) => {
      context.report({ node, messageId: 'html', data: { name } });
    };

    return {
      'JSXAttribute[name.name="dangerouslySetInnerHTML"]'(
        /** @type {import('estree').Node} */ node,
      ) {
        report(node, 'dangerouslySetInnerHTML');
      },
      // spread や createElement に渡す object
      'ObjectExpression > Property:matches([key.name="dangerouslySetInnerHTML"], [key.value="dangerouslySetInnerHTML"])'(
        /** @type {import('estree').Node} */ node,
      ) {
        report(node, 'dangerouslySetInnerHTML');
      },
      AssignmentExpression(node) {
        if (node.left.type !== 'MemberExpression') return;
        const name = propertyName(node.left);
        if (name === 'innerHTML' || name === 'outerHTML') report(node, name);
      },
      MemberExpression(node) {
        const name = propertyName(node);
        if (name === 'insertAdjacentHTML') report(node, name);
        if ((name === 'write' || name === 'writeln') && isGlobal(node.object, 'document')) {
          report(node, `document.${name}`);
        }
      },
    };
  },
};
