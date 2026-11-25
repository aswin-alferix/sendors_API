import { randomUUID } from 'node:crypto';

/**
 * Records keep the UI's original shape: a string `id` (UUID) plus fields,
 * no Mongo `_id`/`userId`/`__v` in responses. Dates serialise to ISO strings.
 * Legacy rows written by the old Next.js routes already have a UUID `id`, so
 * they keep their ids after the move.
 */
export const newId = (): string => randomUUID();

export function toApi<T extends object>(
  doc: T | null | undefined,
): Omit<T, '_id' | '__v' | 'userId'> | null {
  if (!doc) return null;
  const { _id, __v, userId, ...rest } = doc as T & {
    _id?: unknown;
    __v?: unknown;
    userId?: unknown;
  };
  void _id;
  void __v;
  void userId;
  return rest;
}

export function toApiList<T extends object>(
  docs: T[],
): Omit<T, '_id' | '__v' | 'userId'>[] {
  return docs.map((d) => toApi(d)!);
}

/** Schema options shared by the content collections. */
export const CONTENT_SCHEMA_OPTIONS = {
  versionKey: false,
  // The documents have their own string `id`; turn off Mongoose's `id` virtual.
  id: false,
} as const;
