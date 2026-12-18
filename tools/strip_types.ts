import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

/** Blanks out the types of a standalone TypeScript script; every other character stays in place. */
export function stripTypes(file: string): string {
  return stripTypeScriptTypes(readFileSync(file, 'utf8'));
}
