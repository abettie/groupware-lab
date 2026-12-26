import { propertyName } from './ast.js';

const globals = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest']);
const globalObjects = new Set(['globalThis', 'window', 'global', 'self']);
const networkModules = /^(node:)?(http|https|http2|net|tls|dgram)$|^undici($|\/)/;
/** 通信をしない関数。名前を指定した import だけを許す */
const pureNet = new Set(['isIP', 'isIPv4', 'isIPv6']);

/**
 * 文字列の literal と、式のない template literal の値。
 *
 * @param {unknown} node
 */
function literal(node) {
  const source = /** @type {import('estree').Expression | null | undefined} */ (node);
  if (source?.type === 'Literal') return String(source.value);
  if (source?.type === 'TemplateLiteral' && source.expressions.length === 0) {
    return source.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** @param {object} node `importKind` と `exportKind` は TypeScript の構文 */
function isTypeOnly(node) {
  const kinds = /** @type {{ importKind?: string, exportKind?: string }} */ (node);
  return kinds.importKind === 'type' || kinds.exportKind === 'type';
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { allow: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
    messages: {
      network: '{{name}} は直接使えません。外部の service は platform の共通部品を使ってください。',
    },
  },
  create(context) {
    /** @type {unknown} */
    const raw = context.options[0];
    const options = /** @type {{ allow?: string[] } | undefined} */ (raw);
    const allow = new Set(options?.allow);

    /** @param {import('estree').Node} node @param {string} name */
    const report = (node, name) => {
      context.report({ node, messageId: 'network', data: { name } });
    };

    /** @param {import('estree').Node} node @param {unknown} source */
    const checkModule = (node, source) => {
      const name = literal(source);
      if (name !== undefined && networkModules.test(name) && !allow.has(name)) report(node, name);
    };

    /**
     * 型だけのもの、と通信をしない関数だけの import は許す。
     *
     * @param {import('estree').ImportDeclaration | import('estree').ExportNamedDeclaration} node
     */
    const checkDeclaration = (node) => {
      if (!node.source || isTypeOnly(node)) return;
      const { specifiers } = node;
      const isNet = /^(node:)?net$/.test(String(node.source.value));
      const harmless = specifiers.every((specifier) => {
        if (isTypeOnly(specifier)) return true;
        const imported =
          specifier.type === 'ImportSpecifier'
            ? specifier.imported
            : specifier.type === 'ExportSpecifier'
              ? specifier.local
              : undefined;
        return isNet && imported?.type === 'Identifier' && pureNet.has(imported.name);
      });
      if (specifiers.length > 0 && harmless) return;
      checkModule(node, node.source);
    };

    /** @param {import('estree').Expression | import('estree').Super} node */
    const isGlobalObject = (node) => node.type === 'Identifier' && globalObjects.has(node.name);

    /** @param {import('eslint').Scope.Scope} scope */
    const checkScope = (scope) => {
      for (const reference of scope.references) {
        const { identifier, resolved } = reference;
        // 同じ名前の引数や変数は、別のもの
        if (!globals.has(identifier.name) || (resolved && resolved.defs.length > 0)) continue;
        // `typeof fetch` と型の名前は、通信をしない
        const typed = /** @type {{ isValueReference?: boolean }} */ (reference);
        const parent = /** @type {{ parent?: { type: string } }} */ (identifier).parent;
        if (typed.isValueReference === false || parent?.type === 'TSTypeQuery') continue;
        report(/** @type {import('estree').Identifier} */ (identifier), identifier.name);
      }
      scope.childScopes.forEach(checkScope);
    };

    return {
      ImportDeclaration: checkDeclaration,
      ExportNamedDeclaration: checkDeclaration,
      ExportAllDeclaration(node) {
        if (!isTypeOnly(node)) checkModule(node, node.source);
      },
      ImportExpression(node) {
        checkModule(node, node.source);
      },
      /** @param {import('estree').Node} node `import x = require()` は TypeScript の構文 */
      TSImportEqualsDeclaration(node) {
        const { moduleReference } = /** @type {{ moduleReference: { expression?: unknown } }} */ (
          /** @type {unknown} */ (node)
        );
        if (!isTypeOnly(node)) checkModule(node, moduleReference.expression);
      },
      CallExpression(node) {
        const { callee } = node;
        const requires =
          (callee.type === 'Identifier' && callee.name === 'require') ||
          (callee.type === 'MemberExpression' && propertyName(callee) === 'getBuiltinModule');
        if (requires) checkModule(node, node.arguments[0]);
      },
      MemberExpression(node) {
        const name = propertyName(node);
        if (name !== undefined && globals.has(name) && isGlobalObject(node.object)) {
          report(node, name);
        }
      },
      VariableDeclarator(node) {
        if (!node.init || !isGlobalObject(node.init) || node.id.type !== 'ObjectPattern') return;
        for (const property of node.id.properties) {
          if (property.type !== 'Property' || property.key.type !== 'Identifier') continue;
          if (globals.has(property.key.name)) report(property, property.key.name);
        }
      },
      'Program:exit'(node) {
        checkScope(context.sourceCode.getScope(node));
      },
    };
  },
};
