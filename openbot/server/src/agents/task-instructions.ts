import { TASK_FRAME, taskInputsForModel } from "@openbot/shared/task-brief";
import type { PlanLanguageModel } from "./plan-model";

type Options = Parameters<PlanLanguageModel["doStream"]>[0];

export function taskInstructionsModel(model: PlanLanguageModel): PlanLanguageModel {
  function prepare(options: Options): Options {
    let hasTask = false;
    const prompt = options.prompt.map(message => {
      if (message.role !== "user") return message;
      const content = message.content.map(part => {
        if (part.type !== "text") return part;
        const inputs = taskInputsForModel(part.text);
        if (!inputs) return part;
        hasTask = true;
        return { ...part, text: inputs.join("\n\n") };
      });
      return { ...message, content };
    });
    // Only the application's fixed instructions are promoted. Person-authored text, earlier
    // requests and attachments retain their user role, and persisted messages retain their IDs.
    return hasTask ? {
      ...options,
      prompt: [{ role: "system", content: TASK_FRAME.join("\n") }, ...prompt],
    } : options;
  }
  return {
    specificationVersion: "v3",
    get provider() { return model.provider; },
    get modelId() { return model.modelId; },
    get supportedUrls() { return model.supportedUrls; },
    doGenerate: options => model.doGenerate(prepare(options)),
    doStream: options => model.doStream(prepare(options)),
  };
}
