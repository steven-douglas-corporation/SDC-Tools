// The checks a free-form query must pass before it reaches SQL Server.
//
// These are a backstop, not the protection. What actually keeps a query read-only is
// the SQL login (SELECT-only) and the always-rolled-back transaction in run.ts; what
// keeps restricted figures from a person who may not see them is the restricted SQL
// login, which SQL Server itself enforces. A text filter cannot do either job: SQL has
// too many ways to say the same thing.

export class QueryRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryRejectedError";
  }
}

const FORBIDDEN_IDENT = /\b(password|pwd|secret|api_key|token)\b/i;
/** Statements that write, run code, or change the session, wherever they appear. */
const FORBIDDEN_VERB =
  /\b(insert|update|delete|merge|drop|alter|create|truncate|exec|execute|grant|revoke|deny|backup|restore|shutdown|dbcc|openrowset|opendatasource|openquery|xp_\w+|sp_\w+|waitfor|into)\b/i;
export const MAX_QUERY_CHARS = 20_000;

/** Removes comments and string literals, so a keyword inside either is not mistaken for SQL. */
export function stripLiteralsAndComments(sql: string): string {
  return sql
    .replace(/--[^\r\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/N?'(?:[^']|'')*'/g, "''");
}

/** Returns the statement to run, or throws QueryRejectedError saying why not. */
export function assertReadOnlyQuery(input: unknown): string {
  if (typeof input !== "string") throw new QueryRejectedError("sql must be text.");
  const statement = input.trim().replace(/;\s*$/, "");
  if (!statement) throw new QueryRejectedError("Empty query.");
  if (statement.length > MAX_QUERY_CHARS) throw new QueryRejectedError("The query is too long.");

  const bare = stripLiteralsAndComments(statement);
  if (bare.includes("/*") || bare.includes("*/")) throw new QueryRejectedError("Unfinished comment in the query.");
  if (bare.includes(";")) throw new QueryRejectedError("Only one statement is allowed.");
  if (!/^\s*(select|with)\b/i.test(bare)) throw new QueryRejectedError("Only SELECT/WITH queries are allowed.");

  const verb = bare.match(FORBIDDEN_VERB);
  if (verb) throw new QueryRejectedError(`Only read-only queries are allowed ("${verb[0]}" is not).`);
  const ident = bare.match(FORBIDDEN_IDENT);
  if (ident) throw new QueryRejectedError(`The query refers to a sensitive column ("${ident[0]}").`);
  return statement;
}
