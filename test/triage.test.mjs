import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";
import { parseModelOutput } from "../triage.mjs";

const silentLog = { warn() {}, error() {} };
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

let server;
let baseUrl;

before(async () => {
  // Настоящий имитатор модели из mock-ai.mjs, без подмен.
  server = createApp({ log: silentLog });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function triage(body, { raw = false } = {}) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

describe("сбой модели → manual_review", () => {
  for (const tag of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    test(`${tag} → 200 manual_review`, async () => {
      const result = await triage({ text: `Когда будет доставка? ${tag}` });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, MANUAL_REVIEW);
    });
  }

  test("[timeout] → manual_review не позже чем через ~300 мс", async () => {
    const started = performance.now();
    const result = await triage({ text: "Сколько стоит доставка? [timeout]" });
    const elapsed = performance.now() - started;
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, MANUAL_REVIEW);
    // Имитатор «думает» 1200 мс; ответ должен прийти по нашему таймауту, а не по его.
    assert.ok(elapsed < 800, `ответ пришёл через ${Math.round(elapsed)} мс`);
  });
});

describe("некорректный ввод → 400 invalid_input", () => {
  const cases = [
    ["пустая строка", { text: "" }],
    ["только пробелы", { text: "   \n " }],
    ["нет поля text", { message: "привет" }],
    ["text — число", { text: 42 }],
    ["text — null", { text: null }],
    ["тело — массив", ["text"]],
    ["тело — null", null],
  ];
  for (const [name, body] of cases) {
    test(name, async () => {
      const result = await triage(body);
      assert.equal(result.status, 400);
      assert.deepEqual(result.body, { status: "invalid_input" });
    });
  }

  test("битый JSON", async () => {
    const result = await triage('{"text": "доставка"', { raw: true });
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { status: "invalid_input" });
  });
});

describe("успешный разбор → ready", () => {
  const cases = [
    ["Когда будет доставка заказа?", "delivery"],
    ["Какая цена у тарифа?", "pricing"],
    ["Хочу поменять email в профиле", "other"],
  ];
  for (const [text, topic] of cases) {
    test(`${topic}: ${text}`, async () => {
      const result = await triage({ text });
      assert.equal(result.status, 200);
      assert.equal(result.body.status, "ready");
      assert.equal(result.body.topic, topic);
      assert.equal(typeof result.body.draft, "string");
      assert.ok(result.body.draft.trim().length > 0);
    });
  }
});

test("модель бросила исключение синхронно или вернула не строку → manual_review", async () => {
  const cases = [
    () => { throw new Error("boom"); },
    async () => undefined,
    async () => JSON.stringify(null),
    async () => JSON.stringify({ topic: "delivery", draft: 123 }),
  ];
  for (const classify of cases) {
    const app = createApp({ classify, log: silentLog });
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/triage`, {
      method: "POST",
      body: JSON.stringify({ text: "доставка" }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), MANUAL_REVIEW);
    await new Promise((resolve) => app.close(resolve));
  }
});

test("parseModelOutput принимает только допустимую тему и непустой черновик", () => {
  assert.deepEqual(parseModelOutput('{"topic":"pricing","draft":"Ок"}'), { topic: "pricing", draft: "Ок" });
  assert.equal(parseModelOutput('{"topic":"refund","draft":"Ок"}'), null);
  assert.equal(parseModelOutput('{"topic":"other","draft":"  "}'), null);
  assert.equal(parseModelOutput("not json"), null);
});
