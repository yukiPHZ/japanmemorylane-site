const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
};

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: {
      ...jsonHeaders,
      ...(init.headers || {}),
    },
  });

const methodNotAllowed = () =>
  json(
    { error: "method_not_allowed" },
    {
      status: 405,
      headers: {
        allow: "POST",
      },
    },
  );

export async function onRequestPost() {
  return json(
    {
      ok: false,
      error:
        "Multi-image journey endpoint is temporarily disabled for maintenance.",
    },
    { status: 503 },
  );
}

export async function onRequest({ request }) {
  if (request.method === "POST") {
    return onRequestPost();
  }

  return methodNotAllowed();
}
