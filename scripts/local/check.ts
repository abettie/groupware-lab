export type Check = (name: string, work: () => Promise<boolean>) => Promise<void>;
