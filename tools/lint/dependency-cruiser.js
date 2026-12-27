// import の境界の規則(docs/design/basic-design.md 8 章)

/**
 * 機能の参照の方向。ここにない機能は、base だけを参照できる。
 * 上位の機能を足すときは、この表だけを直す。
 */
const base = ['directory', 'notification'];
const chain = ['poll', 'schedule', 'facility'];
/** @type {Record<string, string[] | 'all'>} */
const allowedFeatures = {
  portal: 'all',
  ...Object.fromEntries(chain.map((name, i) => [name, [...chain.slice(i + 1), ...base]])),
};

const serverFeatures = '^apps/server/src/features/';
const webFeatures = '^apps/web/src/features/';
const schemaFile = `${serverFeatures}[^/]+/schema(\\.ts$|/)`;
const testFile = '\\.test\\.tsx?$';
const webTestSupport = '^apps/web/src/shared/test/';

// src の中で file を置いてよい場所。ここ以外は層の規則が効かないため、参照そのものを禁止する
const layouts = [
  {
    src: '^apps/server/src/',
    places: '^apps/server/src/(platform|control|entry|features/[^/]+)/',
    guide: 'platform/、control/、entry/、features/{機能}/',
  },
  {
    src: '^apps/web/src/',
    places: '^apps/web/src/((shared|app|features/[^/]+)/|(main|app|app\\.test)\\.tsx$)',
    guide: 'shared/、features/{機能}/、app/、main.tsx、app.tsx',
  },
];

/** @returns {import('dependency-cruiser').IForbiddenRuleType[]} */
function layoutRules() {
  return layouts.flatMap(({ src, places, guide }) => {
    const common = {
      name: 'outside-layout',
      comment: `src の code は ${guide} に置いてください。`,
      severity: /** @type {const} */ ('error'),
    };
    return [
      { ...common, from: { path: src, pathNot: places }, to: {} },
      { ...common, from: {}, to: { path: src, pathNot: places } },
    ];
  });
}

/**
 * 機能どうしの参照の規則。server の schema.ts どうしは、外部キーのために参照してよい。
 *
 * @param {object} rule
 * @param {string} rule.name
 * @param {string} rule.comment
 * @param {string} rule.root 機能の directory の親
 * @param {string} rule.from 参照元の機能名。$1 で使うため 1 つの group にする
 * @param {string[]} [rule.fromNot]
 * @param {string[]} rule.allowed 自分のほかに参照してよい path
 * @returns {import('dependency-cruiser').IForbiddenRuleType[]}
 */
function featureRule({ name, comment, root, from, fromNot = [], allowed }) {
  /** @type {(fromPath: string, exclude: string[], toNot: string[]) => import('dependency-cruiser').IForbiddenRuleType} */
  const forbid = (fromPath, exclude, toNot) => ({
    name,
    comment,
    severity: 'error',
    from: { path: fromPath, pathNot: exclude },
    to: { path: root, pathNot: [`${root}$1/`, ...toNot] },
  });

  if (root !== serverFeatures) return [forbid(`${root}${from}/`, fromNot, allowed)];
  return [
    forbid(`${root}${from}/`, [schemaFile, ...fromNot], allowed),
    forbid(`${root}${from}/schema(\\.ts$|/)`, fromNot, [...allowed, schemaFile]),
  ];
}

/**
 * @param {string} root
 * @param {string} index 公開用の file
 */
function boundaryRules(root, index) {
  const publicFile = `${root}[^/]+/${index}$`;
  const listed = Object.keys(allowedFeatures).join('|');

  return [
    ...featureRule({
      name: 'feature-public-only',
      comment: 'ほかの機能は、その index.ts から公開されたものだけを使ってください。',
      root,
      from: '([^/]+)',
      allowed: [publicFile],
    }),
    ...Object.entries(allowedFeatures).flatMap(([feature, allowed]) =>
      allowed === 'all'
        ? []
        : featureRule({
            name: 'feature-direction',
            comment: `${feature} が参照できる機能は ${allowed.join('、')} だけです(tools/lint/dependency-cruiser.js の表)。`,
            root,
            from: `(${feature})`,
            allowed: [`${root}(${allowed.join('|')})/`],
          }),
    ),
    ...featureRule({
      name: 'feature-direction',
      comment: `この機能が参照できるのは ${base.join(' と ')} だけです(tools/lint/dependency-cruiser.js の表)。`,
      root,
      from: '([^/]+)',
      fromNot: [`${root}(${listed})/`],
      allowed: [`${root}(${base.join('|')})/`],
    }),
  ];
}

const platform = '^apps/server/src/platform/';
const dbTests = '^apps/server/test/';
// 外部キーのために、schema.ts どうしは部品をまたいで参照できる。platform が公開するのは 1 file だけ
const platformSchema = `${platform}[^/]+/schema\\.ts$`;
const platformSchemaSource = `${platform}[^/]+/schema(\\.ts$|/)`;
const anySchema = `(${schemaFile}|${platformSchema})`;

/**
 * platform の部品の公開の境界と、参照元を限る module。
 *
 * @returns {import('dependency-cruiser').IForbiddenRuleType[]}
 */
function platformRules() {
  // index.ts のほかに部品の外から参照する module は、それぞれの規則で参照元を限る
  const published = `${platform}[^/]+/index\\.ts$|${platform}db/(commit|control|internal|raw)\\.ts$|${platform}auth/ops\\.ts$|${platform}log/describe-error\\.ts$|/control-schema(\\.ts$|/)`;
  const publicOnly = {
    name: 'platform-public-only',
    comment:
      'platform の部品の外からは、その部品の index.ts だけを参照できます(db/internal.ts は platform/tenant と platform/ops だけ)。',
    severity: /** @type {const} */ ('error'),
  };
  /** @type {(name: string, comment: string, to: string, from: string[]) => import('dependency-cruiser').IForbiddenRuleType} */
  const only = (name, comment, to, from) => ({
    name,
    comment,
    severity: 'error',
    from: { path: '^apps/', pathNot: [...from, dbTests, testFile] },
    to: { path: to },
  });
  const src = (/** @type {string} */ path) => `^apps/server/src/${path}`;

  return [
    {
      ...publicOnly,
      from: { path: `${platform}([^/]+)/`, pathNot: platformSchemaSource },
      to: { path: `${platform}[^/]+/`, pathNot: [`${platform}$1/`, published] },
    },
    {
      ...publicOnly,
      from: { path: `${platform}([^/]+)/schema(\\.ts$|/)` },
      to: { path: `${platform}[^/]+/`, pathNot: [`${platform}$1/`, published, platformSchema] },
    },
    {
      ...publicOnly,
      from: { path: '^apps/', pathNot: [`${platform}[^/]+/`, dbTests, schemaFile] },
      to: { path: `${platform}[^/]+/`, pathNot: published },
    },
    {
      ...publicOnly,
      from: { path: schemaFile },
      to: { path: `${platform}[^/]+/`, pathNot: [published, platformSchema] },
    },
    {
      ...publicOnly,
      from: { path: '^apps/', pathNot: [src('platform/(db|tenant|ops)/'), dbTests] },
      to: { path: `${platform}db/internal\\.ts$` },
    },
    only(
      'after-commit-platform-only',
      'commit の後の処理を登録できるのは platform だけです。',
      `${platform}db/commit\\.ts$`,
      [src('platform/')],
    ),
    only(
      'raw-sql-jobs-only',
      'SQL の文字列を送れるのは platform/jobs だけです。',
      `${platform}db/raw\\.ts$`,
      [src('platform/(jobs|db)/')],
    ),
    only(
      'control-db-restricted',
      '共通 DB は、control と一部の platform だけが使います。機能は型も含めて参照できません。',
      `${platform}db/control\\.ts$`,
      [src('(control|entry)/'), src('platform/(auth|tenant|audit|jobs|ops|db)/')],
    ),
    only(
      'control-db-restricted',
      '共通 DB の table は、control と一部の platform だけが使います。',
      '/control-schema(\\.ts$|/)',
      [src('control/'), src('platform/(auth|tenant|audit|jobs|ops|db)/')],
    ),
    {
      name: 'tenant-connection-restricted',
      comment:
        'テナントの接続と context を作れる module は限られます。機能と control は import type だけを使ってください。',
      severity: 'error',
      from: {
        path: '^apps/',
        pathNot: [src('platform/(tenant|auth|jobs|ops|http)/'), src('entry/'), dbTests, testFile],
      },
      to: {
        path: `${platform}tenant/`,
        // tenant の table は、外部キーのために schema.ts から参照する(部品の境界の規則が限る)
        pathNot: ['/control-schema(\\.ts$|/)', platformSchema],
        dependencyTypesNot: ['type-only'],
      },
    },
    only(
      'ops-only-from-entry',
      'platform/ops は強い権限を使うため、entry/ops.ts だけが参照できます。',
      `${platform}ops/`,
      [src('entry/ops\\.ts$'), src('platform/ops/')],
    ),
    only(
      'auth-ops-restricted',
      'platform/auth/ops.ts は認可を確かめないため、platform/ops だけが参照できます。',
      `${platform}auth/ops\\.ts$`,
      [src('platform/ops/')],
    ),
    only(
      'object-store-restricted',
      'S3 の client は platform/storage、platform/tenant、entry だけが使います。機能は platform/storage を使ってください。',
      `${platform}object-store/`,
      [src('platform/(object-store|storage|tenant)/'), src('entry/')],
    ),
    only(
      'events-restricted',
      'event を送れるのは、platform/jobs が渡す ctx と entry だけです。',
      `${platform}events/`,
      [src('platform/(events|jobs)/'), src('entry/')],
    ),
    only(
      'secrets-restricted',
      '秘密情報を読めるのは platform/tenant、platform/ops、entry だけです。',
      `${platform}secrets/`,
      [src('platform/(tenant|ops|secrets)/'), src('entry/')],
    ),
    {
      name: 'logger-from-context',
      comment:
        'logger を作れるのは entry だけです。ctx.log を使い、型は import type で参照してください。',
      severity: 'error',
      from: { path: '^apps/', pathNot: [src('(entry|platform/log)/'), dbTests, testFile] },
      // describe-error.ts は logger を作らない
      to: {
        path: `${platform}log/`,
        pathNot: `${platform}log/describe-error\\.ts$`,
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'entry-imports',
      comment: 'entry が機能と control から参照できるのは、routes.ts、jobs.ts、index.ts だけです。',
      severity: 'error',
      from: { path: src('entry/'), pathNot: testFile },
      to: {
        path: src('(features/[^/]+|control)/'),
        pathNot: src('(features/[^/]+|control|control/[^/]+)/(routes|jobs|index)\\.ts$'),
      },
    },
  ];
}

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    ...layoutRules(),
    ...platformRules(),
    {
      name: 'src-imports-only-src',
      comment:
        'src の外の code には層の規則が効きません。参照するものは src の中に置いてください。',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: testFile },
      // package、Node.js の module、解決できない import は、ほかの規則が調べる
      to: {
        pathNot: '^(apps|packages)/[^/]+/src/|(^|/)node_modules/',
        dependencyTypesNot: ['core'],
        couldNotResolve: false,
      },
    },
    {
      name: 'config-only-from-entry',
      comment:
        '設定を読むのは entry だけです。値は引数で受け取ってください(型は import type で参照できます)。',
      severity: 'error',
      from: { pathNot: '^apps/server/src/(entry|platform/config)/' },
      to: { path: '^apps/server/src/platform/config/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'web-no-node-modules',
      comment: '画面の code はブラウザーで動くため、Node.js の module を使えません。',
      severity: 'error',
      from: { path: '^apps/web/src/', pathNot: [testFile, webTestSupport] },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'test-support-only-from-tests',
      comment: 'shared/test/ はテスト専用です。本番の code から参照できません。',
      severity: 'error',
      from: { pathNot: [testFile, webTestSupport] },
      to: { path: webTestSupport },
    },
    {
      name: 'gallery-is-isolated',
      comment: 'app/gallery は見本の画面です。本番の code から参照できません。',
      severity: 'error',
      from: { pathNot: '^apps/web/src/app/gallery/' },
      to: { path: '^apps/web/src/app/gallery/' },
    },
    {
      name: 'platform-is-lowest',
      comment:
        'platform は features、control、entry を参照できません。必要な処理は引数で受け取ってください。',
      severity: 'error',
      from: { path: '^apps/server/src/platform/' },
      to: { path: '^apps/server/src/(features|control|entry)/' },
    },
    {
      name: 'features-control-separate',
      comment:
        'features と control は互いに参照できません。共通の処理は platform に置いてください。',
      severity: 'error',
      from: { path: '^apps/server/src/(features|control)/' },
      to: { path: '^apps/server/src/(features|control)/', pathNot: '^apps/server/src/$1/' },
    },
    {
      name: 'entry-is-top',
      comment:
        'entry は起動だけを行います。ほかから参照する処理は platform か features に置いてください。',
      severity: 'error',
      // 分離テストは、すべての API の一覧(entry/routes.ts)を読む
      from: { pathNot: '^apps/server/(src/entry|test)/' },
      to: { path: '^apps/server/src/entry/' },
    },
    {
      name: 'no-web-from-server',
      comment:
        'server と contract は画面の code を参照できません。共有するものは packages/contract に置いてください。',
      severity: 'error',
      from: { path: '^(apps/server|packages/contract)/' },
      to: { path: '^apps/web/' },
    },
    {
      name: 'contract-is-independent',
      comment: 'packages/contract は apps を参照できません。',
      severity: 'error',
      from: { path: '^packages/contract/' },
      to: { path: '^apps/' },
    },
    {
      name: 'web-server-types-only',
      comment: '画面から server を参照できるのは型だけです。import type を使ってください。',
      severity: 'error',
      from: { path: '^apps/web/' },
      to: { path: '^apps/server/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'web-shared-no-features',
      comment: '画面の shared は features を参照できません。',
      severity: 'error',
      from: { path: '^apps/web/src/shared/' },
      to: { path: webFeatures },
    },
    ...boundaryRules(serverFeatures, 'index\\.ts'),
    ...boundaryRules(webFeatures, 'index\\.tsx?'),
    {
      name: 'index-no-own-schema',
      comment: 'table は公開しません。index.ts からは service の関数を公開してください。',
      severity: 'error',
      from: { path: `${serverFeatures}([^/]+)/index\\.ts$` },
      to: { path: `${serverFeatures}$1/schema(\\.ts$|/)` },
    },
    {
      name: 'no-circular',
      comment: '循環する参照があります。共通の部分を下位の module に分けてください。',
      severity: 'error',
      from: {},
      // schema どうしだけの循環は許す
      to: { circular: true, via: { pathNot: anySchema } },
    },
    {
      name: 'external-client-only-in-platform',
      comment:
        '外部の client は apps/server/src/platform/ だけが使います。platform の共通部品を使ってください。',
      severity: 'error',
      from: {
        path: '^(apps|packages)/',
        // DB を使うテストは、準備と確認のために client を直接使う
        pathNot: '^apps/server/(src/platform|test)/',
      },
      to: {
        // drizzle は、DB に接続する driver だけを対象にする(pg-core は schema の定義に使う)
        path: '(^|node_modules/)(@types/)?(pg|drizzle-orm/(node-postgres|postgres-js|pg-proxy|pglite|neon[^/]*|vercel-postgres|xata-http|aws-data-api|bun-sql|netlify-db|prisma)|pg-boss|@aws-sdk/[^/]+|@node-rs/argon2|pino)($|/)',
      },
    },
    {
      name: 'no-unresolvable',
      comment: 'import 先がありません。path(拡張子を含む)と package 名を確認してください。',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-undeclared-package',
      comment:
        'package.json にない package です。使う workspace の dependencies に追加してください。',
      severity: 'error',
      from: {},
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'no-dev-dependency-in-src',
      comment:
        'devDependencies は本番の code で使えません。使う workspace の dependencies に追加してください。',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: [testFile, webTestSupport] },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^(apps|packages)/[^/]+/(gallery/)?dist/|^tools/lint/fixtures/' },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.d.ts'],
    },
  },
};
