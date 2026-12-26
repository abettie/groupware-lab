import defineRouteInRoutes from './define-route-in-routes.js';
import noAmbientNow from './no-ambient-now.js';
import noConsoleAccess from './no-console-access.js';
import noDirectNetwork from './no-direct-network.js';
import noDirectRoute from './no-direct-route.js';
import noEnvAccess from './no-env-access.js';
import noForgedContext from './no-forged-context.js';
import noImportMetaEnv from './no-import-meta-env.js';
import noLocalTime from './no-local-time.js';
import noModuleState from './no-module-state.js';
import noRawHtml from './no-raw-html.js';
import noRawTable from './no-raw-table.js';
import noSchemaReexport from './no-schema-reexport.js';
import noStdStreams from './no-std-streams.js';
import noUnsafeServerApi from './no-unsafe-server-api.js';
import noUnsafeSql from './no-unsafe-sql.js';
import restrictHonoImports from './restrict-hono-imports.js';

// no-restricted-syntax などは、後から書いた設定が前の設定を丸ごと上書きする。
// 領域ごとに切り替えられるように、規則を 1 つずつ分けている。
export default {
  rules: {
    'define-route-in-routes': defineRouteInRoutes,
    'no-ambient-now': noAmbientNow,
    'no-console-access': noConsoleAccess,
    'no-direct-network': noDirectNetwork,
    'no-direct-route': noDirectRoute,
    'no-env-access': noEnvAccess,
    'no-forged-context': noForgedContext,
    'no-import-meta-env': noImportMetaEnv,
    'no-local-time': noLocalTime,
    'no-module-state': noModuleState,
    'no-raw-html': noRawHtml,
    'no-raw-table': noRawTable,
    'no-schema-reexport': noSchemaReexport,
    'no-std-streams': noStdStreams,
    'no-unsafe-server-api': noUnsafeServerApi,
    'no-unsafe-sql': noUnsafeSql,
    'restrict-hono-imports': restrictHonoImports,
  },
};
