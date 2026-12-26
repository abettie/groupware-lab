const containers = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'Array']);
const readonlyTypes = new Set(['ReadonlySet', 'ReadonlyMap', 'ReadonlyArray', 'Readonly']);

/**
 * TypeScript の構文も含む node のうち、ここで見る項目。
 *
 * @typedef {object} AnyNode
 * @property {string} type
 * @property {string} [name]
 * @property {string} [operator]
 * @property {AnyNode} [typeName]
 * @property {AnyNode} [typeAnnotation]
 * @property {AnyNode} [expression]
 * @property {AnyNode} [callee]
 * @property {AnyNode} [property]
 * @property {AnyNode} [value]
 * @property {AnyNode} [id]
 * @property {AnyNode | null} [init]
 * @property {AnyNode[]} [arguments]
 * @property {(AnyNode | null)[]} [elements]
 * @property {AnyNode[]} [properties]
 */

/** @param {AnyNode | undefined} type */
const isReadonlyType = (type) =>
  (type?.type === 'TSTypeReference' && readonlyTypes.has(type.typeName?.name ?? '')) ||
  (type?.type === 'TSTypeOperator' && type.operator === 'readonly');

/**
 * 後から中身を足すための入れ物を返す。
 *
 * @param {AnyNode | null | undefined} node
 * @param {boolean} top 宣言の値そのものか
 * @returns {AnyNode[]}
 */
function containersIn(node, top) {
  if (!node) return [];
  switch (node.type) {
    case 'TSAsExpression':
    case 'TSSatisfiesExpression': {
      const annotation = node.typeAnnotation;
      const constant = annotation?.typeName?.name === 'const' || isReadonlyType(annotation);
      return constant ? [] : containersIn(node.expression, top);
    }
    case 'NewExpression': {
      const name = node.callee?.name ?? node.callee?.property?.name ?? '';
      return containers.has(name) && node.arguments?.length === 0 ? [node] : [];
    }
    case 'ArrayExpression':
      if (top && node.elements?.length === 0) return [node];
      return (node.elements ?? []).flatMap((element) => containersIn(element, false));
    case 'ObjectExpression':
      if (top && node.properties?.length === 0) return [node];
      return (node.properties ?? []).flatMap((property) => containersIn(property.value, false));
    default:
      return [];
  }
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      state:
        'module に値を残せません。request やテナントをまたいで引き継がれます。関数の中で作るか、変更しない定数にしてください(as const、ReadonlySet などの注釈)。',
    },
  },
  create(context) {
    return {
      VariableDeclaration(node) {
        const parent = node.parent.type;
        if (parent !== 'Program' && parent !== 'ExportNamedDeclaration') return;
        if (/** @type {{ declare?: boolean }} */ (node).declare) return;
        if (node.kind !== 'const') {
          context.report({ node, messageId: 'state' });
          return;
        }
        for (const declaration of node.declarations) {
          const { id, init } = /** @type {AnyNode} */ (/** @type {unknown} */ (declaration));
          if (isReadonlyType(id?.typeAnnotation?.typeAnnotation)) continue;
          if (containersIn(init, true).length > 0) {
            context.report({ node: declaration, messageId: 'state' });
          }
        }
      },
    };
  },
};
