# BingeWatch MCP App (ChatGPT Widget, No Auth)

This project is an **MCP app for ChatGPT** that helps with movie/TV discovery using the OMDb API.

It includes:

- MCP server endpoint (`/mcp`) using SSE
- ChatGPT widget UI for browsing results
- tools for:
  - title search (`movie`, `series`, `episode`)
  - title details (including poster/metadata)
  - recommendations (`similar`, `genre`, `actor`, `director`)

## What this project is for

- Learning/building a ChatGPT MCP app with tools + widget UI
- Testing local MCP connector flows with a public tunnel (ngrok)
- Exploring movie/TV discovery using OMDb-backed metadata

## Current status / limitations

- `No auth`: this app does **not** implement authentication/authorization.
- Intended for local development and demos right now.
- CSS/UI works but needs cleanup and visual updates.
- Recommendations are heuristic (OMDb is not a recommendation engine).
- Uses a simple MCP SSE setup (not hardened for production traffic).

## Tech stack

- Node.js
- TypeScript
- `@modelcontextprotocol/sdk`
- `dotenv`
- `tsx`

## Local setup

1. Install dependencies

```bash
npm install
```

2. Create a local env file

```bash
cp .env.example .env
```

3. Add your OMDb API key to `.env`

```env
OMDB_API_KEY=your_key_here
PORT=8000
WIDGET_DOMAIN=
```

## Run locally

Start the server:

```bash
npm start
```

Optional type-check:

```bash
npm run typecheck
```

Local endpoints:

- `http://localhost:8000/` (app info / health)
- `http://localhost:8000/api/search?query=batman`
- `http://localhost:8000/api/title?imdbId=tt0372784`
- `http://localhost:8000/api/recommend?imdbId=tt0372784&mode=similar`
- `http://localhost:8000/mcp` (MCP endpoint for ChatGPT)

## Connect to ChatGPT (via ngrok or similar)

To test this as a ChatGPT MCP app, expose your local server publicly and use the public `/mcp` URL.

1. Run the app locally (`npm start`)
2. Expose port `8000` (example: `ngrok http 8000`)
3. Copy the public HTTPS URL
4. Set `WIDGET_DOMAIN` in `.env` to that URL
5. Restart the server
6. Use `<public-url>/mcp` as the MCP endpoint in ChatGPT

Example:

```env
WIDGET_DOMAIN=https://your-subdomain.ngrok-free.app
```

MCP endpoint:

```text
https://your-subdomain.ngrok-free.app/mcp
```

## Example prompts in ChatGPT

- `Open the binge-watch dashboard`
- `Use search_titles to find sci-fi movies named Dune`
- `Get title details for tt0816692 with full plot`
- `Recommend titles similar to Interstellar`
- `Recommend by actor for tt0903747`

## Project files

- `src/server.ts` - HTTP routes, OMDb integration, MCP tools, SSE transport
- widget UI files in `src/` - ChatGPT app interface (HTML/CSS/JS)
- `.env.example` - local environment variable template

## TODO / improvements

- Fix and improve CSS styling / responsive layout polish
- Improve loading/error/empty states in the widget UI
- Add auth before any real public deployment
- Add tests and stronger validation around API/tool inputs
- Improve recommendation ranking quality

## Notes

- The app normalizes OMDb `"N/A"` values into cleaner output (`null` / empty arrays).
- Basic in-memory caching is included to reduce repeated OMDb requests.
