import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  OUTLOOK_TABLE_READY,
  OUTLOOK_TABLE_TOOL,
} from "@openbot/shared/outlook-table";
import { InteractiveSurface } from "@/components/channels/interactive-surface";
import {
  OutlookTable,
  outlookTableParameters,
} from "@/components/channels/outlook-table";
import { asText } from "@/lib/plugins/tool-result";

export function OutlookTableTool() {
  useRenderTool({
    name: OUTLOOK_TABLE_TOOL,
    parameters: outlookTableParameters,
    render: ({ parameters, result, toolCallId }) => {
      if (typeof result !== "string" || asText(result) !== OUTLOOK_TABLE_READY)
        return null;
      const filters = outlookTableParameters.safeParse(parameters ?? {});
      return filters.success ? (
        <InteractiveSurface key={toolCallId} title="Correos de Outlook">
          <OutlookTable initial={filters.data} />
        </InteractiveSurface>
      ) : null;
    },
  });
  return null;
}
