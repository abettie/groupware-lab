import { propertyName } from './ast.js';

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      place: 'defineRoute は routes.ts で使ってください(API の一覧を 1 か所で確かめるため)。',
    },
  },
  create(context) {
    /** @param {import('estree').Node} node */
    const report = (node) => {
      context.report({ node, messageId: 'place' });
    };
    /** @param {import('estree').Node} name */
    const isDefineRoute = (name) => name.type === 'Identifier' && name.name === 'defineRoute';

    return {
      ImportSpecifier(node) {
        if (isDefineRoute(node.imported)) report(node);
      },
      ExportSpecifier(node) {
        if (isDefineRoute(node.local)) report(node);
      },
      MemberExpression(node) {
        if (propertyName(node) === 'defineRoute') report(node);
      },
    };
  },
};
