import {
  GetParameterCommand,
  ParameterNotFound,
  PutParameterCommand,
  SSMClient,
} from '@aws-sdk/client-ssm';
import type { SecretStore } from './store.ts';

/** SSM Parameter Store の SecureString */
export function createSsmSecretStore(options: {
  region: string;
  endpoint?: string | undefined;
}): SecretStore {
  const { region, endpoint } = options;
  const client = new SSMClient({ region, ...(endpoint === undefined ? {} : { endpoint }) });
  return {
    async get(name) {
      try {
        const result = await client.send(
          new GetParameterCommand({ Name: name, WithDecryption: true }),
        );
        return result.Parameter?.Value;
      } catch (error) {
        if (error instanceof ParameterNotFound) return undefined;
        throw error;
      }
    },
    async create(name, value) {
      await client.send(
        new PutParameterCommand({
          Name: name,
          Value: value,
          Type: 'SecureString',
          Overwrite: false,
        }),
      );
    },
  };
}
