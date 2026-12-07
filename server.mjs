import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify as mockClassify } from "./mock-ai.mjs";
import { INVALID_INPUT, MAX_BODY_BYTES, MODEL_TIMEOUT_MS, parseInput, triage } from "./triage.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/** Читает тело запроса. Слишком большое тело (> MAX_BODY_BYTES) считаем некорректным вводом. */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function handleTriage(request, response, options) {
  const rawBody = await readBody(request);
  const text = rawBody === null ? null : parseInput(rawBody);
  if (text === null) return json(response, 400, INVALID_INPUT);
  return json(response, 200, await triage(text, options));
}

/** Создаёт HTTP-сервер. classify, timeoutMs и log можно подменить в тестах. */
export function createApp({ classify = mockClassify, timeoutMs = MODEL_TIMEOUT_MS, log = console } = {}) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response, { classify, timeoutMs, log });
    } catch (error) {
      log.error("[server] unexpected error", error);
      if (!response.headersSent) json(response, 500, { status: "server_error" });
    }
  });
}

// Запускаем сервер, только если файл запущен напрямую (node server.mjs), а не импортирован тестом.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, "127.0.0.1", () => {
    console.log(`Listening on http://127.0.0.1:${port}`);
  });
}
