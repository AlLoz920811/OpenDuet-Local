/** Ranges count Unicode code points, not UTF-8 bytes or UTF-16 code units. */
export const FILE_READ_RANGE_LIMIT = 16_000;
export const FILE_READ_RANGE_DEFAULT = 8_000;
export const FILE_READ_RANGE_MAX_BYTES = 16 * 1024 * 1024;
export const FILE_READ_RANGE_DESCRIPTION =
  "Optional offset and limit read a Unicode-code-point range (offset starts at 0; limit defaults to 8000, maximum 16000). Follow range.nextOffset to continue. Ranged files are limited to 16 MiB. Omit both fields for the existing bounded preview.";

export type FileReadRange = {
  offset: number;
  limit: number;
};
export type FileReadRangeResult = FileReadRange & {
  nextOffset: number;
  totalCharacters: number;
  unit: "unicode_code_points";
};

/** Used at the computer boundary as well as by direct workspace callers. */
export function parseFileReadRange(input: {
  offset?: unknown;
  limit?: unknown;
}): FileReadRange | undefined {
  if (input.offset === undefined && input.limit === undefined) return;
  const offset = input.offset === undefined ? 0 : input.offset;
  const limit =
    input.limit === undefined ? FILE_READ_RANGE_DEFAULT : input.limit;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new RangeError(
      "offset must be a nonnegative safe integer of Unicode code points.",
    );
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > FILE_READ_RANGE_LIMIT
  )
    throw new RangeError(
      `limit must be an integer from 1 to ${FILE_READ_RANGE_LIMIT} Unicode code points.`,
    );
  return { offset, limit };
}
