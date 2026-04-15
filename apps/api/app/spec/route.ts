export const dynamic = 'force-static';

const config = JSON.stringify({
  theme: 'saturn',
  layout: 'sidebar',
  defaultOpenAllTags: false,
  metaData: {
    title: 'Switchbord API Reference',
    description: 'Public REST API for the Switchbord WhatsApp operations platform.',
  },
});

export async function GET() {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Switchbord API Reference</title>
</head>
<body>
  <script
    id="api-reference"
    data-url="/spec/openapi.json"
    data-configuration='${config}'
  ></script>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
</body>
</html>`;

  return new Response(html, {
    headers: { 'Content-Type': 'text/html' },
  });
}
