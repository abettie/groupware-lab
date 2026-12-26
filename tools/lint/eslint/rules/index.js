import noAmbientNow from './no-ambient-now.js';
import noEnvAccess from './no-env-access.js';
import noImportMetaEnv from './no-import-meta-env.js';
import noLocalTime from './no-local-time.js';
import noRawHtml from './no-raw-html.js';
import noUnsafeServerApi from './no-unsafe-server-api.js';
import restrictHonoImports from './restrict-hono-imports.js';

// no-restricted-syntax などは、後から書いた設定が前の設定を丸ごと上書きする。
// 領域ごとに切り替えられるように、規則を 1 つずつ分けている。
export default {
  rules: {
    'no-ambient-now': noAmbientNow,
    'no-env-access': noEnvAccess,
    'no-import-meta-env': noImportMetaEnv,
    'no-local-time': noLocalTime,
    'no-raw-html': noRawHtml,
    'no-unsafe-server-api': noUnsafeServerApi,
    'restrict-hono-imports': restrictHonoImports,
  },
};
