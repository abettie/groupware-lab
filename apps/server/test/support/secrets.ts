import type { SecretStore } from '../../src/platform/secrets/index.ts';

/** memory の保管先。set は、password の変更を再現するテストだけが使う */
export interface MemorySecretStore extends SecretStore {
  set(name: string, value: string): void;
}

export function createMemorySecretStore(): MemorySecretStore {
  const values = new Map<string, string>();
  return {
    get: (name) => Promise.resolve(values.get(name)),
    create(name, value) {
      if (values.has(name)) return Promise.reject(new Error(`すでにあります: ${name}`));
      values.set(name, value);
      return Promise.resolve();
    },
    set: (name, value) => void values.set(name, value),
  };
}
