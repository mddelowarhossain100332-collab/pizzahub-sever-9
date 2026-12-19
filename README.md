# PizzaHub Server (Express + MongoDB)

REST API for **PizzaHub** — a role-based pizza ordering and delivery platform handling menu browsing, orders, vendor subscription upgrades (Stripe), and admin moderation.

Live link:https://pizzahub-client-9.vercel.app

Live API:https://pizzahub-sever-9.vercel.app

Client Repo:https://github.com/mddelowarhossain100332-collab/pizzahub-client-9

Server Repo:https://github.com/mddelowarhossain100332-collab/pizzahub-sever-9

---

## Key Features
* **Menu API:** Search, category/location filtering, price sorting (`price_asc` / `price_desc`), pagination, and approval-based public visibility.
* **Orders API:** Order creation, duplicate active order prevention, ownership checks, and one-time atomic status transitions (`pending` → `accepted` / `rejected` / `cancelled`).
* **Vendor Subscription (Stripe):** Checkout session creation and webhook-verified Premium activation (`/api/payments/webhook`).
* **Admin Controls:** User/role moderation, menu review, and read-only transaction records.

---

## Tech Stack (npm packages)
* `express`
* `cors`
* `dotenv`
* `mongodb`
* `jose`
* `stripe`

---

## Environment Variables
Set these in your local `.env` and production hosting dashboard (never commit `.env`):

| Variable | Purpose |
| :--- | :--- |
| `PORT` | Server port (e.g., `5000`) |
| `MONGODB_URI` | MongoDB connection string |
| `DB_NAME` | Target database name |
| `CLIENT_URL` | Frontend origin (CORS & JWKS verification) |
| `STRIPE_SECRET_KEY` | Stripe secret key |
| `STRIPE_WEBHOOK_SECRET` | Webhook signing secret |
| `STRIPE_PRICE_ID` | Vendor Premium subscription price ID |

> Better Auth, Google OAuth, and ImgBB API keys are configured on the client side.

---

## Run Locally

```bash
npm install
# Create a .env file and fill in the required variables above
npm run dev