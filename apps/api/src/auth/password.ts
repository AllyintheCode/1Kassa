import { hash, verify } from '@node-rs/argon2';

/** Argon2id (library default) with a server-side pepper (docs/phase-1/02-architecture.md §5). */
const OPTIONS = { memoryCost: 65_536, timeCost: 3, parallelism: 1 } as const;

export function hashPassword(password: string, pepper: string): Promise<string> {
  return hash(password, { ...OPTIONS, secret: Buffer.from(pepper, 'utf8') });
}

export async function verifyPassword(passwordHash: string, password: string, pepper: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password, { secret: Buffer.from(pepper, 'utf8') });
  } catch {
    return false;
  }
}

let dummy: Promise<string> | undefined;
/** Keeps response time similar when the e-mail does not exist (prevents user enumeration). */
export function dummyHash(pepper: string): Promise<string> {
  dummy ??= hashPassword('dummy-password-for-timing', pepper);
  return dummy;
}
