const ALLOWED_ORIGINS = new Set([
  "https://japanmemorylane.com",
  "https://www.japanmemorylane.com",
  "http://localhost:8788",
  "http://127.0.0.1:8788",
]);

const MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;
const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const jsonResponse = (body, status) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });

export async function verifyRequestGuard(request, env) {
  if (request.method === "POST") {
    const origin = (request.headers.get("origin") || "").trim();
    if (!ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse(
        {
          ok: false,
          error: "Forbidden origin.",
        },
        403,
      );
    }
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isFinite(contentLength) || contentLength < 0) {
      return jsonResponse(
        {
          ok: false,
          error: "Invalid Content-Length header.",
        },
        400,
      );
    }
    if (contentLength > MAX_PAYLOAD_BYTES) {
      return jsonResponse(
        {
          ok: false,
          error: "Payload exceeds the 6MB limit.",
        },
        413,
      );
    }
  }

  const turnstileSecret =
    typeof env?.TURNSTILE_SECRET_KEY === "string"
      ? env.TURNSTILE_SECRET_KEY.trim()
      : "";

  if (turnstileSecret) {
    const token = (request.headers.get("x-turnstile-token") || "").trim();
    if (!token) {
      return jsonResponse(
        {
          ok: false,
          error: "Missing Turnstile token.",
        },
        401,
      );
    }

    try {
      const formBody = new URLSearchParams();
      formBody.set("secret", turnstileSecret);
      formBody.set("response", token);

      const remoteIp = request.headers.get("cf-connecting-ip");
      if (remoteIp) {
        formBody.set("remoteip", remoteIp);
      }

      const verifyRes = await fetch(TURNSTILE_VERIFY_URL, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
        },
        body: formBody.toString(),
      });

      if (!verifyRes.ok) {
        return jsonResponse(
          {
            ok: false,
            error: "Turnstile verification failed.",
          },
          403,
        );
      }

      const verifyData = await verifyRes.json();
      if (!verifyData?.success) {
        return jsonResponse(
          {
            ok: false,
            error: "Turnstile verification failed.",
          },
          403,
        );
      }
    } catch {
      return jsonResponse(
        {
          ok: false,
          error: "Turnstile verification failed.",
        },
        403,
      );
    }
  }

  return null;
}
