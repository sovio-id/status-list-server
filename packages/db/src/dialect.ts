/** postgres:// and postgresql:// use PostgreSQL; anything else is SQLite. */
export const isPostgresUrl = (url: string): boolean =>
  /^postgres(ql)?:\/\//i.test(url);
