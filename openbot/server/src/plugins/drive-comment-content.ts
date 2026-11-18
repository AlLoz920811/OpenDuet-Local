/** Drive has no plain location field; retain the approved context in its visible body. */
export function driveCommentContent(
  location: string,
  quote: string,
  message: string,
): string {
  return `${location}\nCita: «${quote}»\n\n${message}`;
}
