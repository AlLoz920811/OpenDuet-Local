import { IconBrandGithub } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { client } from "@/lib/client";
import { identityProvidersQueryOptions, linkedAccountsQueryOptions } from "@/lib/identity/queries";

export function GithubRepositoryWidget() {
  const accounts = useQuery(linkedAccountsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  const account = accounts.data?.find((entry) => entry.provider === "github");
  return (
    <PageSection title="Repositorios">
      <PageRows>
        <GithubAccessRow
          key={account?.id ?? "unlinked"}
          ready={providers.data?.github === true && account?.status === "active"}
          detail={
            accounts.isError || providers.isError
              ? "No se pudo comprobar la conexión."
              : accounts.isPending || providers.isPending
                ? "Comprobando la conexión…"
                : !providers.data?.github
                  ? "La GitHub App está pendiente de configuración."
                  : account?.status === "active"
                    ? "El agente Desarrollo puede consultar tus repositorios autorizados."
                    : "Vincula tu cuenta para consultar tus repositorios privados."
          }
        />
      </PageRows>
    </PageSection>
  );
}

function GithubAccessRow({ ready, detail }: { ready: boolean; detail: string }) {
  const check = useMutation({
    mutationFn: () => client<{ account: string; count: number }>(
      "/api/identity/github/repositories",
      "access",
      { fallback: "No se pudo verificar el acceso a GitHub." },
    ),
  });
  return (
    <Item size="sm" className="flex-wrap">
      <ItemMedia variant="icon">
        <IconBrandGithub aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-0 basis-[12rem]">
        <ItemTitle>Repositorios privados de GitHub</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
        {ready && check.data && (
          <p className="text-sm text-muted-foreground" role="status">
            {check.data.count > 0
              ? `Acceso comprobado para @${check.data.account}.`
              : "GitHub respondió. La instalación todavía no muestra repositorios privados."}
          </p>
        )}
        {ready && check.isError && (
          <p className="text-sm text-destructive" role="alert">{check.error.message}</p>
        )}
      </ItemContent>
      {ready && (
        <ItemActions>
          <Button size="sm" variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? "Comprobando…" : "Verificar acceso"}
          </Button>
        </ItemActions>
      )}
    </Item>
  );
}
