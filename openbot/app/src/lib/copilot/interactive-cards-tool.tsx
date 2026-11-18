import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  INTERACTIVE_CARDS_READY,
  INTERACTIVE_CARDS_TOOL,
} from "@openbot/shared/interactive-cards";
import { z } from "zod";
import { InteractiveSurface } from "@/components/channels/interactive-surface";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";
import { asText } from "@/lib/plugins/tool-result";

const parameters = z.object({
  title: z.string().min(1).max(100),
  cards: z
    .array(
      z.object({
        title: z.string().min(1).max(100),
        detail: z.string().min(1).max(500),
        url: z.url({ protocol: /^https?$/ }).optional(),
      }),
    )
    .min(1)
    .max(8),
});

function ResultCard({
  card,
}: {
  card: z.infer<typeof parameters>["cards"][number];
}) {
  return (
    <article className="min-w-0 space-y-2 rounded-xl border border-border bg-card p-4 wrap-anywhere">
      <h4 className="font-semibold text-foreground text-sm">{card.title}</h4>
      <p className="whitespace-pre-wrap type-message text-muted-foreground">
        {card.detail}
      </p>
      {card.url && (
        <a
          className="inline-flex min-h-9 items-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
          href={card.url}
          rel="noreferrer"
          target="_blank"
        >
          Abrir fuente
        </a>
      )}
    </article>
  );
}

function InteractiveCards({ title, cards }: z.infer<typeof parameters>) {
  const only = cards[0];
  return (
    <InteractiveSurface title={title}>
      <div
        className="@container min-w-0 space-y-2"
        data-slot="interactive-cards"
      >
        <h3 className="font-semibold text-foreground text-sm wrap-anywhere">
          {title}
        </h3>
        {cards.length === 1 && only ? (
          <ResultCard card={only} />
        ) : (
          <Carousel aria-label={title} opts={{ align: "start" }}>
            <CarouselContent>
              {cards.map((card, index) => (
                <CarouselItem
                  aria-label={`${index + 1} de ${cards.length}`}
                  className="basis-[85%] @lg:basis-1/2"
                  key={`${index}:${card.title}`}
                >
                  <ResultCard card={card} />
                </CarouselItem>
              ))}
            </CarouselContent>
            <div className="mt-2 flex justify-end gap-2">
              <CarouselPrevious className="static m-0 size-9" />
              <CarouselNext className="static m-0 size-9" />
            </div>
          </Carousel>
        )}
      </div>
    </InteractiveSurface>
  );
}

export function InteractiveCardsTool() {
  useRenderTool({
    name: INTERACTIVE_CARDS_TOOL,
    parameters,
    render: ({ parameters: args, result }) => {
      if (
        typeof result !== "string" ||
        asText(result) !== INTERACTIVE_CARDS_READY
      )
        return null;
      const parsed = parameters.safeParse(args);
      return parsed.success ? <InteractiveCards {...parsed.data} /> : null;
    },
  });
  return null;
}
