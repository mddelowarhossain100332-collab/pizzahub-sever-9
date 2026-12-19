import "dotenv/config";
import express from "express";
import cors from "cors";
import { connectDB } from "./src/db.js";
import routes, { stripeWebhook } from "./src/routes.js";
import { errorHandler } from "./src/middleware.js";

const app = express();

const allowedOrigins = [
  "https://pizzahub-client-9.vercel.app",
  process.env.CLIENT_URL,
].filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);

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

app.use(async (req, res, next) => {
  try {
    await ensureDB();
    next();
  } catch (err) {
    next(err);
  }
});

// Webhook must receive the raw body, so it is registered before express.json()
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhook);
app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => res.json({ name: "PizzaHub API", status: "ok" }));
app.get("/api/health", (req, res) => res.json({ ok: true, path: req.originalUrl }));

app.use("/api", routes);

app.use((req, res) => {
  res.status(404).json({ message: "Route not found", path: req.originalUrl });
});
app.use(errorHandler);

const port = process.env.PORT || 5000;
if (!process.env.VERCEL) {
  ensureDB().then(() => app.listen(port, () => console.log(`PizzaHub API on ${port}`)));
}

export default app;