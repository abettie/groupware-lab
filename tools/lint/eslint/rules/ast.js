/**
 * `a.b` と `a['b']` の property 名を返す。実行するまで決まらない名前は undefined。
 *
 * @param {import('estree').MemberExpression} node
 * @returns {string | undefined}
 */
export function propertyName(node) {
  const { property, computed } = node;
  if (!computed) return property.type === 'Identifier' ? property.name : undefined;
  if (property.type === 'Literal') return String(property.value);
  return undefined;
}

/**
 * `name` か `globalThis.name`(`window.name`)の参照かどうか。
 *
 * @param {import('estree').Expression | import('estree').Super} node
 * @param {string} name
 * @returns {boolean}
 */
export function isGlobal(node, name) {
  if (node.type === 'Identifier') return node.name === name;
  return (
    node.type === 'MemberExpression' &&
    node.object.type === 'Identifier' &&
    ['globalThis', 'window'].includes(node.object.name) &&
    propertyName(node) === name
  );
}

/**
 * 分割代入の pattern が、指定した key を取り出すかどうか。
 *
 * @param {import('estree').Pattern} pattern
 * @param {string} name
 */
export function destructures(pattern, name) {
  return (
    pattern.type === 'ObjectPattern' &&
    pattern.properties.some(
      (p) => p.type === 'Property' && p.key.type === 'Identifier' && p.key.name === name,
    )
  );
}
