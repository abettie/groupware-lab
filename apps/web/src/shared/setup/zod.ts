import { z } from 'zod';

// Zod は object の schema を作るときに new Function を試すため、CSP の違反が出る
z.config({ jitless: true });
