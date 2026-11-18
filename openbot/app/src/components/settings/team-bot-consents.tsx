import { useMutation } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { clearTeamBotConsentsMutationOptions } from "@/lib/team-bots";

/**
 * A Bot someone shared with you uses its owner's connected apps unless you let it use yours on the
 * card it shows you. This forgets every one of those answers, so each such Bot asks again.
 *
 * On Approvals rather than Connections because it is an answer to "may this Bot use my apps",
 * which is the question every other row on Approvals answers, not a connection of its own.
 */
export function TeamBotConsents() {
  const clear = useMutation(clearTeamBotConsentsMutationOptions());
  return (
    <PageSection
      description="Un asistente compartido con usted utiliza las aplicaciones de su propietario. Utiliza el suyo solo donde usted dijo que sí en una conversación."
      title="asistentes compartidos"
    >
      {clear.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {clear.error.message}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>
              Aplicaciones que permite utilizar asistentes compartidos
            </ItemTitle>
            <ItemDescription>
              {clear.isSuccess
                ? "Cada asistente compartido preguntará de nuevo."
                : "Olvida cada respuesta, así que cada asistente compartido pregunta de nuevo."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              disabled={clear.isPending}
              onClick={() => clear.mutate()}
              size="sm"
              variant="outline"
            >
              Restablecer
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
