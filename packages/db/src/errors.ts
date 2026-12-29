const POSTGRES_UNIQUE_VIOLATION = "23505";

/** True if a query failed because the id already exists, on either database. */
export const isUniqueViolation = (error: unknown): boolean => {
  let current: unknown = error;
  while (current instanceof Error) {
    // Bun's PostgreSQL client puts the SQLSTATE in `errno`.
    const { code, errno } = current as { code?: unknown; errno?: unknown };
    if (
      errno === POSTGRES_UNIQUE_VIOLATION ||
      (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) ||
      current.message.includes("UNIQUE constraint failed")
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
};
