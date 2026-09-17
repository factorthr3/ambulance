import 'dotenv/config';

export function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== '' ? v.trim() : undefined;
}

export function requireEnv(name: string, why: string): string {
  const v = env(name);
  if (!v) throw new Error(`Missing ${name} in .env — needed to ${why}.`);
  return v;
}

export function has(...names: string[]): boolean {
  return names.every((n) => env(n) !== undefined);
}

export const paths = {
  out: 'out',
  state: '.state',
  secrets: 'secrets',
} as const;
