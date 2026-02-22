# World Time MCP App (ChatGPT Widget, No Auth)

This project is a small **MCP app for ChatGPT** that serves a world-time widget.

It includes:

- an MCP server (`/mcp`) using SSE
- one MCP tool: `show_world_time_widget`
- a ChatGPT widget UI (`src/widget.html`) that shows live time for:
  - India (`Asia/Kolkata`)
  - New York (`America/New_York`)

## What this project is for

- Learning how to build a basic MCP app for ChatGPT
- Testing MCP tool + widget output flow
- Running locally and exposing with a tunnel (for ChatGPT connector testing)

## Current status / limitations

- `No auth`: this app does **not** implement authentication or authorization.
- Intended for local development / demos only.
- CSS/UI is functional but still needs cleanup and updates.
- Single active SSE session pattern (simple implementation).

## Tech stack

- Node.js
- TypeScript
- `@modelcontextprotocol/sdk`
- `tsx`

## Run locally

1. Install dependencies:

```bash
npm install
```

2. Start the server:

```bash
npm start
```

3. Open/check local endpoints:

- `http://localhost:8000/` (health/info)
- `http://localhost:8000/mcp` (MCP endpoint for ChatGPT connector)

Optional:

```bash
npm run typecheck
```

## Environment variables (optional)

- `PORT` (default: `8000`)
- `WIDGET_DOMAIN` (public HTTPS domain used when exposing the app to ChatGPT, e.g. ngrok URL)

Example:

```bash
PORT=8000 WIDGET_DOMAIN=https://your-subdomain.ngrok-free.app npm start
```

## Connect to ChatGPT (local testing via tunnel)

1. Start the app locally (`npm start`)
2. Expose port `8000` with a tunnel tool (example: `ngrok http 8000`)
3. Copy the public HTTPS URL
4. Restart the app with `WIDGET_DOMAIN` set to that URL (recommended for widget resource loading)
5. Use `<public-url>/mcp` as the MCP endpoint in ChatGPT

Example endpoint:

```text
https://your-subdomain.ngrok-free.app/mcp
```

## Project files

- `src/server.ts` - MCP server + HTTP routes + SSE transport
- `src/widget.html` - ChatGPT widget UI (HTML/CSS/JS)
- `openapi.json` - basic endpoint documentation

## TODO / improvements

- Fix and improve CSS styling / responsive layout polish
- Add authentication before any public deployment
- Support multiple sessions/connections more robustly
- Add tests and input validation
