import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const question = "¿Qué pendientes del proyecto conviene atender primero y cómo mediríamos el avance?";
const enter = (element: HTMLElement, options: KeyboardEventInit = {}) =>
  fireEvent.keyDown(element, { key: "Enter", ...options });

for (const compact of [true, false]) {
  test(`selecting the suggestion then pressing Enter twice sends it exactly once (compact=${compact})`, () => {
    const sent: string[] = [];
    const view = render(<Composer compact={compact} suggestion={question} onSubmit={d => { sent.push(d.text); }} />);
    const button = view.getByRole("button", { name: question });
    expect(button.textContent).toBe(question);
    expect(button.classList.contains("text-white")).toBe(false);
    fireEvent.click(button);
    const editor = view.container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    expect(document.activeElement === editor).toBe(true);
    enter(editor);
    expect(button.textContent).toBe(question);
    expect(button.classList.contains("text-white")).toBe(true);
    enter(editor, { repeat: true });
    expect(sent).toEqual([]);
    enter(editor);
    expect(sent).toEqual([question]);
  });
}

test("a changed suggestion needs a fresh confirmation and a busy composer hides it", () => {
  const sent: string[] = [];
  const draw = (suggestion: string, pending = false) =>
    <Composer compact suggestion={suggestion} pending={pending} onSubmit={d => { sent.push(d.text); }} />;
  const view = render(draw(question));
  const editor = view.container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  enter(editor);
  const next = "¿Qué datos necesitamos para comparar las opciones que mencionaste en el proyecto?";
  view.rerender(draw(next));
  enter(editor);
  expect(sent).toEqual([]);
  view.rerender(draw(next, true));
  expect(view.queryByRole("button", { name: next })).toBeNull();
});

test("a typed question keeps its own normal submission", () => {
  const sent: string[] = [];
  const view = render(<Composer compact suggestion={question} initialValue="Mi pregunta" onSubmit={d => { sent.push(d.text); }} />);
  expect(view.queryByRole("button", { name: question })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Enviar mensaje" }));
  expect(sent).toEqual(["Mi pregunta"]);
});
