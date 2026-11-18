import { UI_LOCALE } from "@/lib/locale";
import { IconKey, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { deleteSavedLoginMutationOptions } from "@/lib/passwords/mutations";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/settings/passwords")({
  component: PasswordsPage,
});

/**
 * The logins you saved from a private sign-in form.
 *
 * The site and username only: a password is write-only, and this page can delete one but never show
 * it. A saved login is used only when you confirm it in a sign-in form.
 */
function PasswordsPage() {
  const logins = useQuery(savedLoginsQueryOptions());
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  return (
    <PageShell
      title="Contraseñas"
      description="Accesos que guardaste al iniciar sesión en el navegador del asistente. Confirmas cada uso y las contraseñas no se muestran al asistente."
    >
      <PageSection title="Accesos guardados">
        {logins.isPending ? null : logins.error ? (
          <p className="text-destructive text-sm" role="alert">
            No se pudieron cargar tus accesos guardados. Recarga la página.
          </p>
        ) : !logins.data.passwordManager ? (
          <PageEmpty>
            Un administrador desactivó el uso de contraseñas guardadas. Tus
            accesos se conservan, pero no se ofrecerán al iniciar sesión.
          </PageEmpty>
        ) : logins.data.logins.length === 0 ? (
          <PageEmpty>
            Aún no tienes accesos guardados. Puedes guardar uno al iniciar
            sesión en un sitio desde el navegador del asistente.
          </PageEmpty>
        ) : (
          <PageRows>
            {logins.data.logins.map((login, index) => (
              <div key={login.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{login.origin}</ItemTitle>
                    <ItemDescription>
                      {login.username}
                      {login.lastUsedAt
                        ? ` · último uso ${new Date(login.lastUsedAt).toLocaleDateString(UI_LOCALE)}`
                        : " · nunca utilizado"}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      aria-label={`Eliminar el inicio de sesión para ${login.origin}`}
                      size="sm"
                      variant="ghost"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(login.id)}
                    >
                      <IconTrash />
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        )}
        {remove.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {remove.error.message}
          </p>
        ) : null}
      </PageSection>
    </PageShell>
  );
}
