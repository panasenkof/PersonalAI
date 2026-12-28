import type * as SQLite from "expo-sqlite";

/**
 * expo-sqlite 57 finalizes EVERY statement of a connection before closing it,
 * including the ones FTS5 owns. FTS5 then finalizes them again and Android
 * aborts the process ("Scudo: invalid chunk state"). Fixed upstream in 58.0.9
 * (expo/expo#50121): after moving to Expo 58, drop this option.
 */
export const LOCAL_MEMORY_OPEN_OPTIONS: SQLite.SQLiteOpenOptions = {
  useNewConnection: true, finalizeUnusedStatementsBeforeClosing: false,
};

/**
 * Without that native cleanup SQLite refuses to close (BUSY) while a query is
 * still running, and Expo 57 cannot retry: the unlocked handle would stay open.
 * So closing first refuses new queries, then waits for the running ones.
 * Covers the four query methods the app uses; each finalizes its own statement
 * before its promise settles. Do not use prepareAsync/getEachAsync on this handle.
 */
export function closeAfterQueries(raw: SQLite.SQLiteDatabase): SQLite.SQLiteDatabase {
  const running = new Set<Promise<unknown>>();
  let closing = false;
  const db: SQLite.SQLiteDatabase = Object.create(raw);
  for (const name of ["execAsync", "runAsync", "getFirstAsync", "getAllAsync"] as const) {
    const query = raw[name] as (...args: unknown[]) => Promise<unknown>;
    Object.defineProperty(db, name, { value: async (...args: unknown[]) => {
      if (closing) throw new Error("application_locked");
      const result = query.apply(raw, args);
      running.add(result);
      try { return await result; }
      finally { running.delete(result); }
    } });
  }
  Object.defineProperty(db, "closeAsync", { value: async () => {
    closing = true;
    await Promise.allSettled([...running]);
    await raw.closeAsync();
  } });
  return db;
}
