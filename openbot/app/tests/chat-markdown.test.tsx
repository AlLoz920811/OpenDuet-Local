import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ChatMarkdown } from "@/components/channels/chat-markdown";
import { normalizeChatMath } from "@/lib/chat-math";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("renders Markdown structure and accessible inline and display equations", async () => {
  const text = String.raw`## ${"Matemáticas"}

Una **${"fracción"}**: $\frac{1}{2}$ y \(e^{i\pi}+1=0\).

\[
\int_0^1 x^2\,dx=\frac{1}{3}
\]

| Concepto | Valor |
| --- | --- |
| Radio | $r^2$ |

- Primero
- Segundo`;
  const view = render(<ChatMarkdown text={text} />);
  await settleReactWork();
  expect(view.getByRole("heading", { name: "Matemáticas" })).toBeTruthy();
  expect(
    view.container.querySelector('[data-streamdown="strong"]')?.textContent,
  ).toBe("fracción");
  expect(view.getByRole("table")).toBeTruthy();
  expect(view.container.querySelectorAll("li")).toHaveLength(2);
  expect(view.container.querySelectorAll("math")).toHaveLength(4);
  expect(view.container.querySelectorAll(".katex-display")).toHaveLength(1);
});

test("code examples, escaped prices and literal LaTeX stay literal", async () => {
  const text = "`\\(x^2\\)` and \\$10\n\n```latex\n\\[a+b\\]\n$x^2$\n```";
  expect(normalizeChatMath(text)).toBe(text);
  const view = render(<ChatMarkdown text={text} />);
  await settleReactWork();
  expect(view.container.querySelector("math")).toBeNull();
  expect(view.container.textContent).toContain("$10");
  expect(view.container.querySelector("pre")?.textContent).toContain("$x^2$");
  const literal = String.raw`[\(reference\)](https://example.org) and \\(literal\\)`;
  expect(normalizeChatMath(literal)).toBe(literal);
});

test("unfinished and invalid math do not break a streaming response", async () => {
  const view = render(
    <ChatMarkdown streaming text={"Antes\n\n$$\n\\frac{1}{"} />,
  );
  await settleReactWork();
  expect(view.container.textContent).toContain("Antes");
  view.rerender(
    <ChatMarkdown text={"Antes\n\n$$\n\\frac{1}{2}\n$$\n\nDespués"} />,
  );
  await settleReactWork();
  expect(view.container.querySelector("math")).toBeTruthy();
  expect(view.container.textContent).toContain("Después");
  view.rerender(<ChatMarkdown text={String.raw`$\notARealCommand{x}$`} />);
  await settleReactWork();
  expect(view.container.textContent).toContain("notARealCommand");
});

test("untrusted HTML and LaTeX do not create executable links or scripts", async () => {
  const view = render(
    <ChatMarkdown
      text={String.raw`<script>alert(1)</script>

[Bad](javascript:alert(1))

$\href{javascript:alert(1)}{click}$`}
    />,
  );
  await settleReactWork();
  expect(view.container.querySelector("script")).toBeNull();
  expect(view.container.querySelector('a[href^="javascript:"]')).toBeNull();
});
