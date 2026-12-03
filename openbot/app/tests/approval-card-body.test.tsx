import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ApprovalCard, FOLD_CHARS } from "@/components/approvals/approval-card";
import { ApprovalCard as PlanApproval, ChoiceCard } from "@/components/gallery/decisions";
import type { ApprovalRequest } from "@/lib/approvals";
import { visualReassignmentQuestion, visualReassignmentRef } from "@openbot/shared/visual-reassignment";

/**
 * The body of what a Bot wants to send, on the card that asks for Allow once.
 *
 * It was a box of fixed height over a body the server had cut to 280 characters, so the card
 * stopped mid-word with nothing to open. The whole body is on the card now: a long one is folded,
 * and "Show all" under it says how much there is and opens it in place.
 */

test("each infrastructure plan displays its own destination, fingerprint and single-use decision", () => {
  for (const cloud of ["AZURE", "GCP", "AWS"]) {
    const record = request("");
    record.action = { ...record.action, toolRef: "infrastructure/terraform_apply",
      scope: cloud + " · proyecto de prueba · 0123456789ab" };
    const card = render(<ApprovalCard chat request={record} onDecide={() => {}} />);
    expect(card.getByText(/¿Autorizas.*plataforma en la nube.*0123456789ab/)).toBeTruthy();
    expect(card.getByRole("button", {name:"Permitir una vez"})).toBeTruthy();
    expect(card.getByRole("button", {name:"Rechazar"})).toBeTruthy();
    expect(card.queryByRole("button", {name:"Permitir siempre"})).toBeNull();
    card.unmount();
  }
});

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

function request(body: string): ApprovalRequest {
  return {
    id: "approval-1",
    status: "pending",
    decision: null,
    result: null,
    createdAt: new Date().toISOString(),
    decidedAt: null,
    action: {
      botId: "bot-1",
      toolRef: "openbot/share_private_information",
      effect: "share_private",
      scope: "external:sam@example.test",
      threadId: "t",
      args: {
        audience: "google-workspace: sam@example.test",
        to: ["sam@example.test"],
        subject: "Re: Glaze delay",
        body,
      },
      target: {},
    },
  } as unknown as ApprovalRequest;
}

const LONG = `Hi Sam,\n\n${"The glaze is delayed; we can substitute Oat Satin or wait two weeks. ".repeat(10)}The ship date moves from Friday to Saturday.\n\nThanks,\nMaya`;

test("el agente que pide permiso firma la tarjeta con opciones verticales y una pregunta sin endpoints", () => {
  const req = request("");
  req.action = {...req.action,requesterRole:"visual",toolRef:"computer_navigate",args:{url:"https://example.test/api/v1/secret"},scope:"Chrome"};
  const view=render(<ApprovalCard chat request={req} onDecide={()=>{}}/>);
  const region=view.getByRole("region");
  expect(region.querySelector("[data-chat-agent=visual]")).toBeTruthy();
  expect(region.textContent).toContain("Agente Visual");
  expect(region.textContent).not.toMatch(/https?:|\/api\/|Chrome/);
  expect(view.getByRole("button",{name:"Rechazar"}).parentElement?.classList.contains("flex-col")).toBe(true);
});
test("a long body is all on the card, folded, with Show all saying how much there is", () => {
  expect(LONG.length).toBeGreaterThan(FOLD_CHARS);
  const view = render(
    <ApprovalCard onDecide={() => {}} request={request(LONG)} />,
  );
  const body = view.getByText(
    (_, element) => element?.textContent === LONG && element.tagName === "P",
  );
  // Nothing is held back from the page, folded or not: the end of the email is there.
  expect(body.textContent).toContain("moves from Friday to Saturday.");
  expect(body.getAttribute("data-folded")).toBe("true");

  const more = view.getByRole("button", { name: /^Mostrar los \d+ caracteres$/ });
  expect(more.textContent).toContain(
    `Mostrar los ${LONG.length.toLocaleString("es-MX")} caracteres`,
  );
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.getAttribute("aria-controls")).toBe(body.id);

  fireEvent.click(more);
  expect(body.getAttribute("data-folded")).toBeNull();
  expect(
    view
      .getByRole("button", { name: "Mostrar menos" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});

test("the reassignment asks one question and offers only the two one-time choices", () => {
  const proposal = request("");
  proposal.action.toolRef = visualReassignmentRef;
  proposal.action.policy = { behaviour: "ask", source: "safety", reason: "Motivo guardado en una versión anterior" };
  const choices: string[] = [];
  const decide = (choice: string) => choices.push(choice);
  const view = render(<ApprovalCard request={proposal} onDecide={decide} />);
  expect(view.getByRole("region").textContent).toBe(visualReassignmentQuestion + "RechazarPermitir una vez");
  const [reject, allow] = view.getAllByRole("button");
  fireEvent.click(reject!);
  fireEvent.click(allow!);
  expect(choices).toEqual(["deny", "allow_once"]);
  view.rerender(<ApprovalCard request={proposal} busy onDecide={decide} />);
  expect(view.getAllByRole("button").every(button => button.hasAttribute("disabled"))).toBe(true);
  view.rerender(<ApprovalCard request={{ ...proposal, status: "denied", decision: "deny" }} />);
  expect(view.queryAllByRole("button")).toHaveLength(0);
  expect(view.getByRole("status").textContent).toBe("Rechazaste esta acción");
});

test("chat approval shows the actual file and sends only the chosen decision", () => {
  const file = request("");
  file.action = { ...file.action, toolRef:"computer_write_file", args:{
    filePath:"OpenDuet--12345678-1234-1234-1234-123456789abc/Notas/prueba.txt",
  }, scope:"carpeta" };
  const answers: string[] = [];
  const view = render(<ApprovalCard chat request={file} onDecide={v => answers.push(v)} />);
  expect(view.getByText("¿Me autorizas a guardar el archivo «Notas/prueba.txt» en la carpeta de este trabajo?")).toBeTruthy();
  expect(view.queryByText("Detalles")).toBeNull();
  expect(view.getAllByRole("button").map(b => b.textContent)).toEqual(["Rechazar", "Permitir una vez", "Permitir siempre"]);
  fireEvent.click(view.getByRole("button",{name:"Permitir una vez"}));
  expect(answers).toEqual(["allow_once"]);
  file.action.policy = {behaviour:"hand_off",source:"safety",reason:"Requiere intervención"};
  view.rerender(<ApprovalCard chat request={file} onDecide={v => answers.push(v)} />);
  expect(view.getAllByRole("button").map(b => b.textContent)).toEqual(["Rechazar","Ya lo hice"]);
  fireEvent.click(view.getByRole("button",{name:"Ya lo hice"}));
  expect(answers).toEqual(["allow_once","handled"]);
});

test("the mail question retains recipients, hidden copies, subject and full message", () => {
  const mail = request(LONG);
  mail.action.args = {...mail.action.args as object, bcc:["archivo@example.test"]};
  const view = render(<ApprovalCard chat request={mail} />);
  const text = view.getByRole("region").textContent;
  for (const fact of ["sam@example.test","con copia oculta a archivo@example.test","Re: Glaze delay",LONG])
    expect(text).toContain(fact);
  expect(view.queryByText("Detalles")).toBeNull();
});

test("a plan uses its custom choices and a multiple-choice answer keeps its original id", async () => {
  const answers: unknown[] = [];
  const respond = async (answer: unknown) => { answers.push(answer); };
  const view = render(<PlanApproval status="executing" args={{title:"Publicar el informe",summary:"Solo para el equipo",approveLabel:"Publicar"}}
    respond={respond} result={undefined}/>);
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.getAllByRole("button").map(b => b.textContent)).toEqual(["Rechazar","Publicar"]);
  await act(async () => { fireEvent.click(view.getByRole("button",{name:"Publicar"})); });
  view.rerender(<ChoiceCard status="executing" args={{title:"¿Qué versión?",options:[{id:"v2",label:"Revisada"}]}} respond={respond} result={undefined}/>);
  await act(async () => { fireEvent.click(view.getByRole("button",{name:"Revisada"})); });
  expect(answers).toEqual([{decision:"approved"},{choice:"v2",label:"Revisada"}]);
});

test("the subject is its own field, and not the body's last line", () => {
  const view = render(
    <ApprovalCard onDecide={() => {}} request={request("Hi Sam")} />,
  );
  expect(view.getByText("Re: Glaze delay")).toBeTruthy();
  expect(view.getByText("Hi Sam").textContent).toBe("Hi Sam");
});

test("a short body is shown as it is, with nothing to open", () => {
  const view = render(
    <ApprovalCard onDecide={() => {}} request={request("Hi Sam, yes.")} />,
  );
  expect(view.queryByRole("button", { name: /^Mostrar los \d+ caracteres$/ })).toBeNull();
  expect(view.getByText("Hi Sam, yes.").getAttribute("data-folded")).toBeNull();
});
