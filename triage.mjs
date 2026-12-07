// Бизнес-логика разбора заявки: проверка ввода, вызов модели с таймаутом
// и валидация ответа модели. Вынесена из server.mjs, чтобы её можно было тестировать.

export const TOPICS = new Set(["delivery", "pricing", "other"]);
export const MODEL_TIMEOUT_MS = 300;
export const MAX_BODY_BYTES = 64 * 1024;

export const MANUAL_REVIEW = Object.freeze({ status: "manual_review", topic: null, draft: null });
export const INVALID_INPUT = Object.freeze({ status: "invalid_input" });

/** Достаёт непустой текст заявки из сырого тела запроса или возвращает null. */
export function parseInput(rawBody) {
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const { text } = body;
  if (typeof text !== "string" || text.trim() === "") return null;
  return text;
}

/**
 * Проверяет ответ модели. HTTP 200 и JSON от модели ещё не значат, что результат годный:
 * тема должна быть из списка, черновик — непустой строкой.
 * Возвращает { topic, draft } или null.
 */
export function parseModelOutput(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (data === null || typeof data !== "object") return null;
  const { topic, draft } = data;
  if (!TOPICS.has(topic)) return null;
  if (typeof draft !== "string" || draft.trim() === "") return null;
  return { topic, draft };
}

/** Вызывает модель, но ждёт не дольше timeoutMs. По таймауту отменяет запрос через AbortSignal. */
async function callWithTimeout(classify, text, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`model timeout after ${timeoutMs} ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Разбирает заявку. Любой сбой модели (таймаут, исключение, битый JSON, неизвестная тема,
 * пустой черновик) превращается в manual_review — менеджер разбирает заявку сам.
 */
export async function triage(text, { classify, timeoutMs = MODEL_TIMEOUT_MS, log = console } = {}) {
  let raw;
  try {
    raw = await callWithTimeout(classify, text, timeoutMs);
  } catch (error) {
    log.warn(`[triage] manual_review: ${error.message}`);
    return MANUAL_REVIEW;
  }
  const result = parseModelOutput(raw);
  if (!result) {
    log.warn(`[triage] manual_review: unusable model output ${JSON.stringify(String(raw).slice(0, 200))}`);
    return MANUAL_REVIEW;
  }
  return { status: "ready", ...result };
}
