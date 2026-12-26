import { propertyName } from './ast.js';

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
 * @property {AnyNode} [object]
 * @property {AnyNode} [parent]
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

const mutators = new Set([
  'set',
  'add',
  'push',
  'delete',
  'clear',
  'unshift',
  'splice',
  'pop',
  'shift',
]);
// import した名前は含めない。repository の add などの呼び出しと区別できない
const moduleDefinitions = new Set(['Variable', 'FunctionName', 'ClassName']);

/**
 * @param {unknown} node
 * @returns {AnyNode}
 */
const anyNode = (node) => /** @type {AnyNode} */ (node);

/**
 * `a.b[c]!.d` の a を返す。
 *
 * @param {AnyNode} node
 */
function rootOf(node) {
  /** @type {AnyNode | undefined} */
  let current = node;
  const wrappers = [
    'MemberExpression',
    'ChainExpression',
    'TSNonNullExpression',
    'TSAsExpression',
    'TSSatisfiesExpression',
  ];
  while (current && wrappers.includes(current.type)) {
    current = current.object ?? current.expression;
  }
  return current?.type === 'Identifier' ? current : undefined;
}

/**
 * module を読み込むときに 1 回だけ実行される関数(即時関数)の中かどうか。
 *
 * @param {AnyNode} node
 */
function inImmediateFunction(node) {
  let inside = false;
  for (let current = node.parent; current; current = current.parent) {
    if (!/Function/.test(current.type)) continue;
    const { parent } = current;
    if (parent?.type !== 'CallExpression' || parent.callee !== current) return false;
    inside = true;
  }
  return inside;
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
    /**
     * 式の元の変数が module 直下のものなら、report する。
     *
     * @param {import('estree').Node} node
     * @param {unknown} target
     */
    const checkTarget = (node, target) => {
      const name = rootOf(anyNode(target))?.name;
      if (name === undefined) return;
      /** @type {import('eslint').Scope.Scope | null} */
      let scope = context.sourceCode.getScope(node);
      let variable;
      for (; scope && !variable; scope = scope.upper) variable = scope.set.get(name);
      const definition = variable?.defs[0];
      if (!variable || !definition || !moduleDefinitions.has(definition.type)) return;
      // class の中では、class の名前は class の scope にもある
      const atModule =
        ['module', 'global'].includes(variable.scope.type) || definition.type === 'ClassName';
      if (atModule) context.report({ node, messageId: 'state' });
    };
    /**
     * @param {import('estree').Node} node
     * @param {import('estree').Node | import('estree').Pattern} target
     */
    const checkMember = (node, target) => {
      if (target.type === 'MemberExpression') checkTarget(node, target);
    };

    return {
      AssignmentExpression(node) {
        checkMember(node, node.left);
      },
      UpdateExpression(node) {
        checkMember(node, node.argument);
      },
      UnaryExpression(node) {
        if (node.operator === 'delete') checkMember(node, node.argument);
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || !mutators.has(propertyName(callee) ?? '')) return;
        checkTarget(node, callee.object);
      },
      VariableDeclaration(node) {
        if (node.kind !== 'const' && inImmediateFunction(anyNode(node))) {
          context.report({ node, messageId: 'state' });
          return;
        }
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
