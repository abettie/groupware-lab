import { app } from './app.ts';
import { createContext, type Context } from './context.ts';
import { destroy, down, list, status } from './lifecycle.ts';
import { mails } from './mails.ts';
import { aws, exec, psql, terraform } from './passthrough.ts';
import { up } from './up.ts';
import { verify } from './verify.ts';

type Command = (context: Context, args: string[]) => Promise<number | undefined>;

const done = (work: Promise<void>) => work.then(() => 0);

const commands = new Map<string, Command>([
  ['up', (context) => done(up(context))],
  ['down', (context) => done(down(context))],
  ['destroy', (context, args) => done(destroy(context, args))],
  ['status', (context) => done(status(context))],
  ['list', (context) => done(list(context))],
  ['terraform', terraform],
  ['aws', aws],
  ['exec', exec],
  ['psql', psql],
  ['mails', mails],
  ['verify', verify],
  ['app', app],
]);

const [name = '', ...args] = process.argv.slice(2);
const command = commands.get(name);
if (command === undefined) {
  console.error(`使い方: npm run local -- <${[...commands.keys()].join(' | ')}>`);
  process.exitCode = 1;
} else {
  try {
    process.exitCode = await command(createContext(), args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
