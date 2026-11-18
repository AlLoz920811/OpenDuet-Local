export function workflowCalendar(
  createdAt: string,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const localDate = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(createdAt));
  return { localDate, timeZone, instant: createdAt };
}
