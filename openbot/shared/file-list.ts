export const DEFAULT_FILE_LIST_PAGE = 20;
export const MAX_FILE_LIST_PAGE = 30;

// A cursor is the last name within this directory, never a filesystem path.
export function parseFileListPage(input: {
  limit?: unknown;
  cursor?: unknown;
}) {
  const { limit = DEFAULT_FILE_LIST_PAGE, cursor } = input;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_FILE_LIST_PAGE
  )
    throw new RangeError(
      "The page limit must be between 1 and " + MAX_FILE_LIST_PAGE + ".",
    );
  if (
    cursor !== undefined &&
    (typeof cursor !== "string" ||
      !cursor.length ||
      cursor.length > 255 ||
      /[/\\\0]/.test(cursor) ||
      cursor === "." ||
      cursor === "..")
  )
    throw new RangeError("The file list cursor is invalid.");
  return { limit, cursor };
}

export const FILE_LIST_DESCRIPTION =
  "List direct children in one workspace folder (path defaults to the root, never recursive). " +
  "Use a targeted path and a page of at most " +
  MAX_FILE_LIST_PAGE +
  " items. Pass the returned nextCursor with the same path only when more results are needed. " +
  "Skip listing to create a new file at a known path; read its project instructions first.";
