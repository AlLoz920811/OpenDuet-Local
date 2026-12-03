import { createFileRoute } from "@tanstack/react-router";
import { PageSheet, useCloseSheet } from "@/components/duet/page-sheet";

/**
 * Open a saved page directly from a historical `/make/<id>` or `/pages/<id>` link.
 */
export const Route = createFileRoute("/_authed/_app/make/$pageId")({
  component: PageRoute,
});

function PageRoute() {
  const { pageId } = Route.useParams();
  const navigate = Route.useNavigate();
  const close = useCloseSheet(() => void navigate({ to: "/" }));
  return <PageSheet key={pageId} onClose={close} pageId={pageId} />;
}
