export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function redirect(location: string, status: 302 | 307 = 302): Response {
  return new Response(null, {
    status,
    headers: {
      Location: location,
      "Cache-Control": "no-store",
    },
  });
}

export function oauthResultPage(input: {
  ok: boolean;
  title: string;
  message: string;
  details?: readonly string[];
}): string {
  const detailList =
    input.details !== undefined && input.details.length > 0
      ? `<ul>${input.details.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>`
      : "";
  const tone = input.ok ? "#0f7b3a" : "#b42318";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)}</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; margin: 0; padding: 3rem 1.5rem;
      background: #f6f7f9; color: #1a1d21; }
    main { max-width: 36rem; margin: 0 auto; background: #fff; border: 1px solid #e4e7ec;
      border-radius: 12px; padding: 1.75rem 1.5rem; }
    h1 { margin: 0 0 0.75rem; font-size: 1.35rem; color: ${tone}; }
    p { margin: 0 0 0.75rem; line-height: 1.5; }
    ul { margin: 0; padding-left: 1.25rem; color: #475467; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.message)}</p>
    ${detailList}
  </main>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
