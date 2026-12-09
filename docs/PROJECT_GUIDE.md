# NexCart project guide

This guide describes the code in the current working tree, including uncommitted work. It is a development guide, not a claim that NexCart is ready for production. The older [progress tracker](progress.md) and parts of the root README predate orders, payments and the Python AI service.

## What NexCart does

NexCart is a full-stack shopping application. Customers can browse products, search, sign in, maintain a cart and wishlist, and see orders. Administrators can inspect inventory and orders. An assistant provides product suggestions and document-based support. A separate local AI service supplies semantic search and support-document retrieval.

The catalog includes sample products imported from DummyJSON. Their prices and stock are illustrative and do not represent a real supplier. Do not use the current checkout for real sales without completing and verifying payments, fulfillment, policies, security and legal requirements.

## Technology and structure

| Location | Responsibility |
| --- | --- |
| `client/` | React 18, Vite, Tailwind, React Router and Axios storefront; also contains the admin pages. |
| `server/` | Node.js/Express API, business logic, authentication, database access, OpenAI and Stripe integrations. |
| `ai-service/` | Python/FastAPI service using Sentence Transformers and in-memory Qdrant for product and support retrieval. |
| `database/migrations/` | Versioned PostgreSQL schema changes. |
| `database/seeds/` | Initial sample catalog SQL. |
| `docs/` | Feature guides, API notes and the support guide used by the assistant. |
| `admin/` | Reserved directory; the implemented admin UI is in `client/src/pages/`. |

Request flow: browser → Express API → PostgreSQL. For Smart search and support retrieval, Express also calls the Python service. Product search results are hydrated from PostgreSQL so current price, stock and active status come from the database. The support service can send retrieved guide excerpts and the user's question to OpenAI if configured.

## Prerequisites

- Node.js 22 and npm. Node 16 cannot run the current Vite/OpenAI dependencies. If using nvm on Windows, select Node 22 in your shell before running npm.
- PostgreSQL, with credentials for a development database. PostgreSQL 18 has been used locally.
- Python 3.10+ and pip for the optional AI search service. The first model download needs internet access and disk space.
- Optional OpenAI API credentials for generated assistant answers. Optional Stripe test credentials for development only.

The Python Qdrant client currently runs in memory; Docker and a separate Qdrant server are not required for this implementation.

## Configuration

Copy `server/.env.example` to `server/.env` and fill in local values. Never commit real secrets. Main settings:

| Variable | Purpose |
| --- | --- |
| `PORT`, `NODE_ENV` | API port and runtime mode. Default port: 5000. |
| `CLIENT_URL`, `ADMIN_URL` | Allowed browser origins; client URL is also used in Stripe redirect URLs. |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | PostgreSQL connection. |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Token signing secret and expiry. Use a strong unique secret outside local development. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Optional OpenAI assistant and support generation. Without a usable key, the assistant uses fallback behavior. |
| `SEMANTIC_SERVICE_URL` | Optional private AI service URL; defaults to `http://127.0.0.1:8001`. |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe test integration configuration; see payment limitations below. |

`GEMINI_API_KEY` is present in an example file, but the implemented assistant uses OpenAI. The example is not evidence of an active Gemini integration.

Copy `client/.env.example` to `client/.env` if needed. `VITE_API_BASE_URL` defaults to `http://localhost:5000/api`. Vite variables are exposed to the browser; never put secret keys in them. When the browser origin differs from `CLIENT_URL`, configure CORS appropriately. Development configuration also allows `127.0.0.1` on the standard client/admin ports.

## Start locally

From the repository root in PowerShell, with Node 22 selected:

```powershell
cd server
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `server/.env` with your development database credentials and a JWT secret. If the database already contains data, back it up and inspect migrations/seeds before running database-changing commands. For a new development database:

```powershell
npm run db:init
npm run db:migrate
npm run db:seed
npm run db:verify
npm run dev
```

In another terminal:

```powershell
cd client
npm install
npm run dev
```

Open `http://localhost:5173/`. The API is normally at `http://localhost:5000`; `GET /api/health` checks liveness and `GET /api/health/ready` checks database readiness. A backend running without a reachable database cannot serve the catalog.

For Smart search and support retrieval, use a third terminal:

```powershell
cd ai-service
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn main:app --host 127.0.0.1 --port 8001
```

The first startup downloads `sentence-transformers/all-MiniLM-L6-v2`. Bind this unauthenticated service to localhost or a trusted private network. See [semantic search](semantic-search.md) and [support search](support-search.md).

## Main user flows

- **Catalog:** `/products` supports keyword search, category selection, sorting and a maximum price. Smart search merges keyword and vector candidates. If the AI service is unavailable, the API returns keyword results and the page reports the fallback.
- **Product details:** `/products/:slug` displays a product and cart/wishlist controls. The API only displays active products publicly.
- **Authentication:** registration and login issue JWTs; protected API routes authenticate the token and admin operations check role. The client stores the token in browser local storage. The cart client also contains an automatic shared demo-account bootstrap; this requires redesign before a real deployment.
- **Cart and wishlist:** customers can add/remove items, change cart quantities and move a wishlisted item to the cart. The server checks stock.
- **Orders:** checkout creates orders from the cart; `/orders` and `/orders/:id` show a signed-in customer's history and details. Checkout and payment flows still need the safeguards listed below.
- **Admin:** `/admin`, `/admin/inventory` and `/admin/orders` are guarded in the client and by server-side admin authorization. Admins can inspect metrics, inventory and order status.
- **Assistant:** shopping mode uses live catalog data and OpenAI when configured, with a catalog fallback. Support mode retrieves sections of the store guide and shows source excerpts. Retrieved context and generated answers can be wrong; inspect the citations.

## Database and sample data

PostgreSQL tables include users, addresses, categories, products, carts and items, wishlists and items, orders and items, payments, reviews and processed webhook events. Amounts use SQL numeric columns. Migrations `001`–`006` cover the initial schema, email normalization, token versions, orders, order idempotency and payment lifecycle additions. The migration runner tracks applied files; inspect [database.md](database.md) and the SQL before changing an existing database.

`server/src/scripts/importDemoCatalog.js` imports DummyJSON sample listings and avoids duplicate slugs. It uses illustrative rupee conversion and initially sets imported stock to zero. `stockSampleProducts.js` sets illustrative stock on imported out-of-stock items; `cleanDemoNames.js` removes old name prefixes. These scripts change database records and are not real supplier synchronization. Initial SQL seeds can update existing matching catalog records: inspect them before reseeding.

## API reference

All endpoints below are mounted under `/api`. Protected endpoints require `Authorization: Bearer <token>` unless noted. Admin routes also require the admin role. Exact request/response fields and validation are defined in the routes, controllers and validators.

| Area | Endpoints |
| --- | --- |
| Health | `GET /health`, `GET /health/ready` |
| Auth | `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` |
| Profile | `GET /users/me`, `PATCH /users/me`, `PATCH /users/me/password` |
| Products | `GET /products`, `GET /products/:id`, `GET /products/slug/:slug`; admin `POST /products`, `PATCH /products/:id`, `DELETE /products/:id` |
| Categories | `GET /categories`, `GET /categories/:id`, `GET /categories/slug/:slug`; admin create/update/delete on `/categories` and `/categories/:id` |
| Cart | `GET /cart`, `POST /cart/items`, `PATCH` or `DELETE /cart/items/:productId`, `DELETE /cart/clear` |
| Wishlist | `GET /wishlist`, `POST /wishlist/items`, `DELETE /wishlist/items/:productId`, `POST /wishlist/items/:productId/move-to-cart` |
| Orders | `GET /orders`, `GET /orders/:id`, `POST /orders/checkout` |
| Admin | `GET /admin/metrics`, `GET /admin/products`, `PATCH /admin/products/:id/stock`, `PATCH /admin/products/:id/toggle-status`, `GET /admin/orders`, `GET /admin/orders/:id`, `PATCH /admin/orders/:id/status` |
| AI | `GET /ai/status`, `POST /ai/chat`, `POST /ai/support` |
| Payments | `GET /payments/config`, authenticated `POST /payments/checkout-session`, `/payments/verify/:orderId`, `/payments/cancel/:orderId`; Stripe webhook `POST /payments/webhook` |

Example: `GET /api/products?search=headphones&mode=semantic&maxPrice=10000&page=1&limit=12`. Semantic results are capped to a candidate set; `searchMode` indicates semantic or keyword fallback. For detailed existing descriptions see [catalog](catalog-api.md), [authentication](auth.md), [cart and wishlist](cart-wishlist-api.md), and [admin](admin-api.md).

## Search and support internals

Express sends active product text to the private Python endpoint. It embeds text with Sentence Transformers and queries an in-memory Qdrant collection. Express combines up to 50 keyword and 200 vector candidates, then retrieves active records and applies category and max-price filters in PostgreSQL. The service rebuilds its index after restart or catalog text changes. It falls back to keyword search for more than 5,000 active products or service errors; this design is for a small development catalog, not scalable indexing.

Support reads [the store guide](support/store-guide.md), splits it by section, and uses a separate vector collection. The API returns excerpts as citations. OpenAI can summarize them, or the service returns excerpts when OpenAI is unavailable. The guide contains no verified returns, delivery or refund policy; add approved policies before claiming them in answers. The storefront currently contains promotional shipping/returns statements that have not been verified against such a policy.

## Testing and troubleshooting

From `server/`, `npm test` runs Vitest and Supertest. Many integration tests write and clean up database records; point them at an isolated test database, inspect their setup/cleanup first, and never run them against production. Focused tests can be run with `npm test -- tests/semantic-search.test.js tests/support.test.js`. From `client/`, `npm run build` checks the production build. Tests and builds are snapshots, not guarantees of production safety.

If the catalog fails to load, check API readiness, database credentials, `VITE_API_BASE_URL`, and browser CORS origin. If Smart search falls back, check that the Python service is listening, dependencies and model are available, and `SEMANTIC_SERVICE_URL` is correct. If Node reports missing `Response` or Vite reports `getRandomValues`, check `node --version` and use Node 22. Do not print `.env` files or credentials into logs.

## Known limitations and next work

1. Stripe checkout/session creation, cancellation and webhook processing have unresolved concurrency and inventory-release risks. Complete reconciliation, idempotency and race-condition tests, then verify end-to-end with Stripe test mode and webhook delivery before considering real payments.
2. Replace shared demo-account bootstrap and review token storage, secrets, rate limits, authentication, authorization and deployment security.
3. Replace sample catalog data with authorized products, real prices and inventory. Supply verified delivery, returns and refund policies and remove unsupported promotional claims.
4. Harden AI grounding, prompt-injection defenses, citation accuracy, evaluation, privacy and costs; document model/provider and failure behavior. Support does not perform account actions.
5. Replace the in-memory vector index with a durable, secured and incrementally updated solution for larger catalogs; add monitoring and recovery.
6. Add deployment configuration, CI, backups, observability, end-to-end tests and reviewed operational procedures. Reviews and other schema tables are not proof of complete customer features.
