import {
  basicCatalog,
  Catalog,
  extractCatalogComponentSchemas,
  type ReactComponentImplementation,
} from "@copilotkit/a2ui-renderer";
import {
  type CopilotKitProviderProps,
  useFrontendTool,
} from "@copilotkit/react-core/v2";
import { A2UI_DEFAULT_GENERATION_GUIDELINES } from "@copilotkit/shared";
import { z } from "zod";

/**
 * Keep the SDK's schemas, data bindings and action handlers. The wrapper only supplies a stable
 * styling hook: the 1.70.1 basic catalog uses inline styles and does not consume the theme prop.
 * These are declarative primitives, not the separately granted OpenBot gallery/custom components.
 */
function branded(
  component: ReactComponentImplementation,
): ReactComponentImplementation {
  const Render = component.render;
  return {
    ...component,
    render: (props) => (
      <div data-openbot-a2ui={component.name} style={{ display: "contents" }}>
        <Render {...props} />
      </div>
    ),
  };
}

export const OPENBOT_A2UI_CATALOG = new Catalog(
  basicCatalog.id,
  Array.from(basicCatalog.components.values(), branded),
  Array.from(basicCatalog.functions.values()),
  basicCatalog.themeSchema,
);

const A2UI_OPTIONS = {
  catalog: OPENBOT_A2UI_CATALOG,
  includeSchema: false,
} satisfies NonNullable<CopilotKitProviderProps["a2ui"]>;

// Keep every renderer available, but send only the requested component contracts to the model.
let uiSchemas: ReturnType<typeof extractCatalogComponentSchemas> | undefined;
const uiSchemaParameters = z.object({
  components: z.array(z.string()).min(1).max(6),
});
export function uiSchemaFor(components: string[]) {
  uiSchemas ??= extractCatalogComponentSchemas(OPENBOT_A2UI_CATALOG);
  const schemas = uiSchemas;
  return {
    catalogId: schemas.catalogId,
    instructions: A2UI_DEFAULT_GENERATION_GUIDELINES,
    components: Object.fromEntries(
      components
        .filter((name) => Object.hasOwn(schemas.components, name))
        .map((name) => [name, schemas.components[name]]),
    ),
    unknown: components.filter(
      (name) => !Object.hasOwn(schemas.components, name),
    ),
  };
}
export function A2UISchemaTool() {
  useFrontendTool({
    name: "get_ui_schema",
    description: `Read A2UI protocol and component schemas before rendering a surface. Available components: ${[...OPENBOT_A2UI_CATALOG.components.keys()].join(", ")}. Request only the components needed.`,
    parameters: uiSchemaParameters,
    handler: async ({ components }) => uiSchemaFor(components),
  });
  return null;
}

/** Prop presence activates the SDK, so an unresolved or disabled capability must omit it. */
export function a2uiProviderOptions(enabled: boolean | undefined) {
  return enabled ? { a2ui: A2UI_OPTIONS } : {};
}
