import { createMathPlugin } from "@streamdown/math";
import { useMemo } from "react";
import { Streamdown } from "streamdown";
import { normalizeChatMath } from "@/lib/chat-math";
import { markdownComponents } from "@/lib/markdown";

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
      components={markdownComponents}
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
