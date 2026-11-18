import {
  IconBuildingBank,
  IconChecks,
  IconChevronRight,
  IconCode,
  IconDeviceDesktop,
  IconFileText,
  IconKey,
  IconLayoutGrid,
  IconListDetails,
  IconPuzzle,
  IconShieldCheck,
  IconUsers,
} from "@tabler/icons-react";
import {
  createFileRoute,
  Link,
  type LinkOptions,
} from "@tanstack/react-router";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { appConfig } from "@/lib/generated/application-config";

export const Route = createFileRoute("/_authed/admin/")({
  component: RouteComponent,
});

/**
 * Grouped by what the decision is about rather than by how the code is organised.
 *
 * "What Bots can reach" is the group an administrator arrives worrying about, so it goes first.
 * Everything in it either grants a capability or fences one in.
 */
const SECTIONS: {
  title: string;
  description: string;
  advanced?: boolean;
  items: {
    description: string;
    icon: React.ComponentType<{ className?: string }>;
    linkOptions: LinkOptions;
    title: string;
  }[];
}[] = [
  {
    title: "Acceso y seguridad",
    description:
      "Define los recursos disponibles y las acciones que necesitan aprobación.",
    items: [
      {
        title: "Credenciales",
        description: "Claves de API y tokens de los servicios conectados.",
        icon: IconKey,
        linkOptions: { to: "/admin/credentials" },
      },
      {
        title: "Límites",
        description: "Acciones restringidas para todos los asistentes.",
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/boundaries" },
      },
      {
        title: "Aprobaciones",
        description: "Acciones que requieren confirmación antes de ejecutarse.",
        icon: IconChecks,
        linkOptions: { to: "/admin/approvals" },
      },
      {
        title: "Computadoras",
        description: "Navegadores, contenedores y acceso a carpetas.",
        icon: IconDeviceDesktop,
        linkOptions: { to: "/admin/computers" },
      },
    ],
  },
  {
    title: "Herramientas compartidas",
    description: "Servicios e instrucciones disponibles para los asistentes.",
    items: [
      {
        title: "Complementos",
        description:
          "Integraciones y herramientas habilitadas para los asistentes.",
        icon: IconPuzzle,
        linkOptions: { to: "/admin/plugins" },
      },
      {
        title: "Habilidades",
        description: "Instrucciones compartidas que se usan con / en el chat.",
        icon: IconFileText,
        linkOptions: { to: "/admin/skills" },
      },
    ],
  },
  {
    title: "Desarrollo y funciones avanzadas",
    description:
      "Opciones para extender el comportamiento y la interfaz del asistente.",
    advanced: true,
    items: [
      {
        title: "Aprendizaje automático",
        description:
          "Aprende de conversaciones terminadas y revisa las habilidades que propone.",
        icon: IconFileText,
        linkOptions: { to: "/admin/learning" },
      },
      {
        title: "Componentes del chat",
        description:
          "Configura los componentes interactivos. Las vistas previas usan datos de ejemplo.",
        icon: IconLayoutGrid,
        linkOptions: { to: "/admin/components" },
      },
      {
        title: "Área de pruebas",
        description:
          "Editor de componentes para desarrolladores con vista previa.",
        icon: IconCode,
        linkOptions: { to: "/admin/playground" },
      },
    ],
  },
  {
    title: "Equipo y políticas avanzadas",
    description: "Usuarios, acceso empresarial y políticas de red y modelos.",
    advanced: true,
    items: [
      {
        title: "Personas",
        description:
          "Usuarios, administradores y acceso al espacio de trabajo.",
        icon: IconUsers,
        linkOptions: { to: "/admin/people" },
      },
      {
        title: "Controles institucionales",
        description:
          "Roles, grupos, inicio de sesión empresarial y políticas de herramientas y modelos.",
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/enterprise" },
      },
      {
        title: "Proveedores de identidad",
        description:
          "Inicio de sesión de la organización con SAML u OpenID Connect.",
        icon: IconBuildingBank,
        linkOptions: { to: "/admin/identity-providers" },
      },
    ],
  },
  {
    title: "Actividad",
    description: "",
    items: [
      {
        title: "Auditoría",
        description: `Acciones realizadas en ${appConfig.brand.productName} y quién las ejecutó.`,
        icon: IconListDetails,
        linkOptions: { to: "/admin/audit" },
      },
    ],
  },
];

function RouteComponent() {
  return (
    <PageShell
      description="Estos ajustes afectan a todos los asistentes de este espacio de trabajo."
      title="Administración"
    >
      {SECTIONS.filter((section) => !section.advanced).map((section) => (
        <PageSection
          description={section.description || undefined}
          key={section.title}
          title={section.title}
        >
          <PageRows>
            {section.items.map((item, index) => (
              <StaggerItem index={index} key={item.title}>
                {/*
                 * The whole row is the link, not a chevron somebody has to aim at: every row here
                 * goes exactly one place, so there is nothing else the row could mean.
                 */}
                <Item
                  render={(props) => <Link {...item.linkOptions} {...props} />}
                  size="sm"
                >
                  <ItemMedia>
                    <item.icon className="size-4 text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{item.title}</ItemTitle>
                    <ItemDescription>{item.description}</ItemDescription>
                  </ItemContent>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Item>
                {index !== section.items.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        </PageSection>
      ))}
      {SECTIONS.filter((section) => section.advanced).map((section) => (
        <details
          className="group mt-6 border-t border-border pt-2"
          key={section.title}
        >
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 rounded-md py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            {section.title}
            <IconChevronRight
              aria-hidden
              className="size-4 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
            />
          </summary>
          <p className="type-sub text-muted-foreground">
            {section.description}
          </p>
          <PageRows>
            {section.items.map((item, index) => (
              <div key={item.title}>
                <Item
                  render={(props) => <Link {...item.linkOptions} {...props} />}
                  size="sm"
                >
                  <ItemMedia>
                    <item.icon className="size-4 text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{item.title}</ItemTitle>
                    <ItemDescription>{item.description}</ItemDescription>
                  </ItemContent>
                  <IconChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                </Item>
                {index !== section.items.length - 1 && <Separator />}
              </div>
            ))}
          </PageRows>
        </details>
      ))}
    </PageShell>
  );
}
