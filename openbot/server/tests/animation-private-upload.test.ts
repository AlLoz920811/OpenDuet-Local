import { expect, test } from "bun:test";
import {
  putPrivateImage,
  retryMediaRead,
} from "../src/plugins/private-animation-image";
import { McpServerError } from "../src/plugins/mcp";
import { creativePrivateTools } from "../src/openduet/multiagent/private-animation";
import { creativeImagePlan } from "../src/openduet/multiagent/creative-image-plan";
import { creativeImageAttachmentId } from "../src/openduet/multiagent/creative-image-storage";
import type { TaskState } from "../src/openduet/multiagent/contracts";
import type { PluginStore } from "../src/plugins/store";

test("preflight on a text-only order preserves private grants and binds the handoff to this artist's workflow",async()=>{
  const scope={ownerId:"owner",botId:"openduet",threadId:"thread"};
  const id=creativeImageAttachmentId(scope,"flow");
  const other=creativeImageAttachmentId(scope,"other-flow");
  const task:TaskState={...creativeImagePlan("Genera una animación de un avatar indio en el mismo formato del que te compartí")!.tasks[1]!,status:"pending",attempt:0};
  const grants=[{ref:"higgsfield/media_upload"},{ref:"higgsfield/media_confirm"}];
  const calls:string[]=[];
  const store={
    listForAgent:async()=>({tools:grants}),
    callTool:async(input:{animatorImage:{attachmentId:string}})=>{
      calls.push(input.animatorImage.attachmentId);
      return {text:"test receipt",isError:false};
    }
  } as unknown as PluginStore;
  const db={} as never;
  const catalog=await creativePrivateTools(db,store,scope,true,task);
  expect(catalog.map(t=>t.definition.name)).toEqual(["mcp__higgsfield__media_upload","mcp__higgsfield__media_confirm"]);
  expect(await creativePrivateTools(db,store,scope,false,task,"flow")).toEqual([]);
  task.checkpoint={input:[],steps:1,calls:[{id:"image",name:"avatar_reference",args:{},state:"completed",result:JSON.stringify({attachmentId:id})}]};
  expect(await creativePrivateTools(db,store,scope,false,task,"other-flow")).toEqual([]);
  const [upload]=await creativePrivateTools(db,store,scope,false,task,"flow");
  const ctx={toolCallId:"upload",signal:new AbortController().signal};
  await expect(upload!.execute({attachmentId:other},ctx)).rejects.toThrow("Elige una imagen");
  await upload!.execute({attachmentId:id},ctx);
  expect(calls).toEqual([id]);
  grants.pop();
  expect(await creativePrivateTools(db,store,scope,true,task)).toEqual([]);
});
test("a rejected read refreshes once; a rejected write and other errors are never retried", async () => {
  for (const [allowed, status, expected] of [
    [true, 401, 2],
    [false, 401, 1],
    [true, 403, 1],
  ] as const) {
    let calls = 0;
    await expect(
      retryMediaRead(allowed, async () => {
        calls++;
        throw new McpServerError("rechazado", status);
      }),
    ).rejects.toThrow();
    expect(calls).toBe(expected);
  }
});
test("private upload sends only the original bytes to signed storage and yields only an id", async () => {
  const bytes = new Uint8Array([98, 0, 255]);
  const send = async (url: URL, init: RequestInit) => {
    expect(url.hostname).toBe("bucket.s3.amazonaws.com");
    expect(init.redirect).toBe("error");
    expect(new Uint8Array(await new Response(init.body).arrayBuffer())).toEqual(
      bytes,
    );
    return new Response(null, { status: 200 });
  };
  const slot = (url: string) =>
    JSON.stringify({ uploads: [{ media_id: "img-123", upload_url: url }] });
  expect(
    await putPrivateImage(
      slot("https://bucket.s3.amazonaws.com/file?sig=test"),
      bytes,
      "image/png",
      send as typeof fetch,
    ),
  ).toBe("img-123");
  await expect(
    putPrivateImage(
      slot("http://127.0.0.1/file"),
      bytes,
      "image/png",
      send as typeof fetch,
    ),
  ).rejects.toThrow();
});
test("accepts the vendor's text upload receipt without evaluating its shell example", async () => {
  const id = "30e9fe22-a8de-4706-9fd6-005631bacb55";
  const destination =
    "https://bucket.s3.amazonaws.com/image?X-Amz-Signature=signed";
  const message = `Media ID: ${id}\nUpload URL: ${destination}\ncurl -X PUT '${destination}'`;
  const send = (async () =>
    new Response(null, { status: 200 })) as typeof fetch;
  expect(
    await putPrivateImage(message, new Uint8Array([1]), "image/png", send),
  ).toBe(id);
});
