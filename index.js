import "dotenv/config";
import express from "express";
import cors from "cors";
import { connectDB } from "./src/db.js";
import routes, { stripeWebhook } from "./src/routes.js";
import { errorHandler } from "./src/middleware.js";

const app = express();
app.use(cors({ origin: process.env.CLIENT_URL, credentials: true }));

// Webhook must receive the raw body, so it is registered before express.json()
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhook);
app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => res.json({ name: "PizzaHub API", status: "ok" }));
app.use("/api", routes);
app.use((req, res) => res.status(404).json({ message: "Route not found" }));
app.use(errorHandler);

const port = process.env.PORT || 5000;
let dbPromise;

function ensureDB() {
  if (!dbPromise) {
    dbPromise = connectDB().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

if (!process.env.VERCEL) {
  ensureDB().then(() => app.listen(port, () => console.log(`PizzaHub API on ${port}`)));
} else {
  app.use(async (req, res, next) => {
    try {
      await ensureDB();
      next();
    } catch (err) {
      next(err);
    }
  });
}

export default app;
