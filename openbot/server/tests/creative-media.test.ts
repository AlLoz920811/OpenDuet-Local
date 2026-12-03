import { expect, test } from "bun:test";
import { mediaForCalls, receiptAssets } from "@openbot/shared/creative-media";
const id = "12345678-1234-4123-8123-123456789012";
const other = "aa345678-1234-4123-8123-123456789012";
const submit = {
  id: "gen",
  name: "mcp__higgsfield__generate_image",
  result: "Submitted 1 job. Wait.\n- " + id + '  "test"',
};
test("projects only the output of the same job; a quote and reference are never an image", () => {
  const rows = mediaForCalls([
    submit,
    { ...submit, id: "quote", args: { params: '{"get_cost":true}' } },
    {
      id: "s",
      name: "jobs_wait",
      result:
        "jobs[2]{index,job_id,status,type,model,result_url}:\n  0," +
        other +
        ',completed,image,model,"https://cdn.example/other.png"\n  1,' +
        id +
        ',completed,image,model,"https://cdn.example/correct.png"',
    },
  ]);
  expect(rows.size).toBe(1);
  expect(rows.get("gen")?.assets).toEqual([
    { id, url: "https://cdn.example/correct.png" },
  ]);
  expect(
    receiptAssets(
      JSON.stringify({
        job_id: id,
        status: "running",
        reference_url: "https://cdn.example/ref.png",
        url: "https://cdn.example/not-ready.png",
      }),
    ),
  ).toEqual([{ id }]);
});
test("projects failures, verified output and queued exports independently", () => {
  expect(
    receiptAssets(
      "Job " +
        id +
        " — completed\nhttps://cdn.example/result.mp4\nuri: https://cdn.example/result.mp4",
    ),
  ).toEqual([{ id, url: "https://cdn.example/result.mp4" }]);
  expect(
    receiptAssets(
      JSON.stringify({
        job_id: id,
        status: "failed",
        url: "https://cdn.example/ref.png",
      }),
    ),
  ).toEqual([{ id, failed: true }]);
  const path = "/api/blender/exports/" + id + "/" + other;
  const card = (statusUrl: string) =>
    mediaForCalls([
      {
        id: "b",
        name: "mcp__blender-local__render_animation",
        result: JSON.stringify({ statusUrl }),
      },
    ]).get("b");
  expect(card(path)?.assets).toEqual([{ statusUrl: path }]);
  expect(card("https://example.org/tracker")?.assets).toEqual([]);
  expect(receiptAssets(JSON.stringify({ url: "javascript:alert(1)" }))).toEqual(
    [],
  );
});
