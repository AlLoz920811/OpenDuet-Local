import { createMathPlugin } from "@streamdown/math";
import { useMemo } from "react";
import { Streamdown } from "streamdown";
import { normalizeChatMath } from "@/lib/chat-math";
import { markdownComponents } from "@/lib/markdown";
import { compactChatImage, Movie } from "./creative-media-card";

const localVideo = /^\/api\/(?:computers\/[\w-]+\/files\/video\?path=|multi-agent\/[a-f\d-]{36}\/(?:video\/[\w-]+\.mp4|avatar\.mp4)(?:\?|$)|blender\/exports\/[a-f\d-]{36}\/[a-f\d-]{36}\/video\.mp4(?:\?|$))/i;

const chatMarkdownComponents = {
  ...markdownComponents,
  a: (({ href, children, ...rest }) => {
    if (href && localVideo.test(href))
      return <Movie url={href} linkText={children ?? "Reproducir video"} />;
    return <markdownComponents.a href={href} {...rest}>{children}</markdownComponents.a>;
  }) satisfies typeof markdownComponents.a,
  img: ({ className: _className, src, ...props }: React.ComponentProps<"img">) => src ? (
    <img {...props} src={src} className={compactChatImage} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
  ) : null,
};

const plugins = { math: createMathPlugin({ singleDollarTextMath: true }) };
const translations = {
  copyCode: "Copiar código",
  copied: "Copiado",
  downloadFile: "Descargar archivo",
  copyTable: "Copiar tabla",
  copyTableAsCsv: "Copiar como CSV",
  copyTableAsMarkdown: "Copiar como Markdown",
  copyTableAsTsv: "Copiar como TSV",
  downloadTable: "Descargar tabla",
  downloadTableAsCsv: "Descargar CSV",
  downloadTableAsMarkdown: "Descargar Markdown",
  viewFullscreen: "Ver en pantalla completa",
  exitFullscreen: "Salir de pantalla completa",
  close: "Cerrar",
};

/** Shared by both sides of the conversation; the saved message remains the original Markdown. */
export function ChatMarkdown({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const content = useMemo(() => normalizeChatMath(text), [text]);
  return (
    <Streamdown
      className="chat-markdown min-w-0 space-y-3 [&_ol]:list-outside [&_ol]:pl-5 [&_ul]:list-outside [&_ul]:pl-5 [&_li]:py-0.5"
      components={chatMarkdownComponents}
      plugins={plugins}
      translations={translations}
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      dir="auto"
    >
      {content}
    </Streamdown>
  );
}
