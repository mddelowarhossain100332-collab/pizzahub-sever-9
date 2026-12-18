import { Router } from "express";
import Stripe from "stripe";
import { col, oid, ObjectId } from "./db.js";
import { verifyJWT, requireRole, isPremium } from "./middleware.js";

const r = Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_placeholder");
const CATEGORIES = ["Classic Pizzas", "Vegetarian Pizzas", "Meat Lovers", "Specialty / Gourmet Pizzas", "Sides & Appetizers", "Beverages & Desserts"];
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const bad = (res, message, code = 400) => res.status(code).json({ message });
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function validateItem(b) {
  const { itemName, category, description, price, location, images } = b;
  if (!itemName?.trim() || !description?.trim() || !location?.trim()) return "Name, description and location are required";
  if (!CATEGORIES.includes(category)) return "Invalid category";
  if (!(Number(price) > 0)) return "Price must be greater than 0";
  if (!Array.isArray(images) || !images.length) return "At least one image is required";
  return null;
}

/* ---------- Public menu ----------
   GET /api/menu?q=&category=&location=&sort=price_asc|price_desc&page=1&limit=12 */
r.get("/menu", wrap(async (req, res) => {
  const { q, category, location, sort, page = 1, limit = 12 } = req.query;
  const filter = { status: "approved" };
  if (q) filter.$or = [{ itemName: { $regex: esc(q), $options: "i" } }, { description: { $regex: esc(q), $options: "i" } }];
  if (category) filter.category = category;
  if (location) filter.location = { $regex: esc(location), $options: "i" };
  const order = sort === "price_asc" ? { price: 1 } : sort === "price_desc" ? { price: -1 } : { createdAt: -1 };
  const lim = Math.min(Number(limit) || 12, 50);
  const total = await col("menuItems").countDocuments(filter);
  const items = await col("menuItems").find(filter).sort(order).skip((Math.max(Number(page), 1) - 1) * lim).limit(lim).toArray();
  res.json({ items: await withVendor(items), total });
}));

r.get("/menu/featured", wrap(async (req, res) => {
  const premium = await col("user").find({ subscriptionPlan: "premium" }).project({ _id: 1 }).toArray();
  const ids = premium.map((u) => u._id);
  let items = await col("menuItems").find({ status: "approved", vendorId: { $in: ids } }).sort({ createdAt: -1 }).limit(6).toArray();
  if (items.length < 6) {
    const more = await col("menuItems").find({ status: "approved", _id: { $nin: items.map((i) => i._id) } }).sort({ createdAt: -1 }).limit(6 - items.length).toArray();
    items = items.concat(more);
  }
  res.json(await withVendor(items));
}));

r.get("/menu/:id", wrap(async (req, res) => {
  const id = oid(req.params.id);
  if (!id) return bad(res, "Invalid item id");
  const item = await col("menuItems").findOne({ _id: id, status: "approved" });
  if (!item) return bad(res, "Item not found", 404);
  res.json((await withVendor([item]))[0]);
}));

async function withVendor(items) {
  const vendors = await col("user").find({ _id: { $in: [...new Set(items.map((i) => String(i.vendorId)))].map((x) => new ObjectId(x)) } }).toArray();
  const map = Object.fromEntries(vendors.map((v) => [String(v._id), v]));
  return items.map((i) => {
    const v = map[String(i.vendorId)];
    return { ...i, vendor: v ? { name: v.businessName || v.name, image: v.image, premium: isPremium(v) } : null };
  });
}

/* ---------- Profile (cannot touch role / subscription / isBlocked) ---------- */
r.patch("/profile", verifyJWT, wrap(async (req, res) => {
  const set = {};
  if (req.body.name?.trim()) set.name = req.body.name.trim();
  if (typeof req.body.image === "string") set.image = req.body.image;
  if (req.user.role === "vendor" && req.body.businessName?.trim()) set.businessName = req.body.businessName.trim();
  if (!Object.keys(set).length) return bad(res, "Nothing to update");
  await col("user").updateOne({ _id: req.user._id }, { $set: set });
  res.json({ message: "Profile updated" });
}));

r.get("/me", verifyJWT, (req, res) => {
  const { _id, name, email, image, role, subscriptionPlan, subscriptionExpiresAt } = req.user;
  res.json({ _id, name, email, image, role, subscriptionPlan, subscriptionExpiresAt });
});

/* ---------- Vendor ---------- */
const vendor = [verifyJWT, requireRole("vendor")];

r.get("/vendor/stats", vendor, wrap(async (req, res) => {
  const vendorId = req.user._id;
  const [totalItems, activeItems, pending, accepted] = await Promise.all([
    col("menuItems").countDocuments({ vendorId }),
    col("menuItems").countDocuments({ vendorId, status: "approved" }),
    col("orders").countDocuments({ vendorId, status: "pending" }),
    col("orders").countDocuments({ vendorId, status: "accepted" }),
  ]);
  res.json({ totalItems, activeItems, pendingOrders: pending, acceptedOrders: accepted, plan: isPremium(req.user) ? "premium" : "free" });
}));

r.post("/vendor/menu", vendor, wrap(async (req, res) => {
  const err = validateItem(req.body);
  if (err) return bad(res, err);
  if (!isPremium(req.user)) {
    const active = await col("menuItems").countDocuments({ vendorId: req.user._id, status: { $in: ["pending", "approved"] } });
    if (active >= 3) return bad(res, "Free plan allows 3 active items. Upgrade to Premium.", 403);
  }
  const { itemName, category, description, price, location, images } = req.body;
  const doc = { vendorId: req.user._id, itemName: itemName.trim(), category, description: description.trim(), price: Number(price), location: location.trim(), images, status: "pending", createdAt: new Date() };
  const { insertedId } = await col("menuItems").insertOne(doc);
  res.status(201).json({ _id: insertedId, message: "Item submitted for admin review" });
}));

r.get("/vendor/menu", vendor, wrap(async (req, res) =>
  res.json(await col("menuItems").find({ vendorId: req.user._id }).sort({ createdAt: -1 }).toArray())));

async function ownItem(req, res) {
  const id = oid(req.params.id);
  if (!id) return bad(res, "Invalid item id"), null;
  const item = await col("menuItems").findOne({ _id: id });
  if (!item) return bad(res, "Item not found", 404), null;
  if (String(item.vendorId) !== String(req.user._id)) return bad(res, "You do not own this item", 403), null;
  return item;
}

r.patch("/vendor/menu/:id", vendor, wrap(async (req, res) => {
  const item = await ownItem(req, res); if (!item) return;
  const err = validateItem({ ...item, ...req.body }); if (err) return bad(res, err);
  const set = {};
  for (const k of ["itemName", "category", "description", "price", "location", "images"]) if (req.body[k] !== undefined) set[k] = k === "price" ? Number(req.body[k]) : req.body[k];
  // vendor may toggle availability, but cannot self-approve or revive a rejected item
  if (req.body.status && ["approved", "inactive"].includes(req.body.status) && ["approved", "inactive"].includes(item.status)) set.status = req.body.status;
  await col("menuItems").updateOne({ _id: item._id }, { $set: set });
  res.json({ message: "Item updated" });
}));

r.delete("/vendor/menu/:id", vendor, wrap(async (req, res) => {
  const item = await ownItem(req, res); if (!item) return;
  await col("menuItems").deleteOne({ _id: item._id });
  res.json({ message: "Item deleted" });
}));

r.get("/vendor/orders", vendor, wrap(async (req, res) => {
  const orders = await col("orders").find({ vendorId: req.user._id }).sort({ createdAt: -1 }).toArray();
  res.json(await withOrderInfo(orders));
}));

r.patch("/vendor/orders/:id", vendor, wrap(async (req, res) => {
  const { status } = req.body;
  if (!["accepted", "rejected"].includes(status)) return bad(res, "Status must be accepted or rejected");
  const id = oid(req.params.id); if (!id) return bad(res, "Invalid order id");
  // vendorId + pending in the filter makes this atomic: only own orders, only once
  const result = await col("orders").updateOne({ _id: id, vendorId: req.user._id, status: "pending" }, { $set: { status } });
  if (!result.matchedCount) return bad(res, "Order not found or no longer pending", 409);
  res.json({ message: `Order ${status}` });
}));

async function withOrderInfo(orders) {
  const items = await col("menuItems").find({ _id: { $in: orders.map((o) => o.itemId) } }).toArray();
  const users = await col("user").find({ _id: { $in: orders.flatMap((o) => [o.customerId, o.vendorId]) } }).toArray();
  const im = Object.fromEntries(items.map((i) => [String(i._id), i]));
  const um = Object.fromEntries(users.map((u) => [String(u._id), { name: u.businessName || u.name, email: u.email, image: u.image }]));
  return orders.map((o) => ({ ...o, item: im[String(o.itemId)], customer: um[String(o.customerId)], vendor: um[String(o.vendorId)] }));
}

/* ---------- Customer orders ---------- */
const customer = [verifyJWT, requireRole("customer", "vendor")]; // admins cannot order

r.post("/orders", customer, wrap(async (req, res) => {
  const { itemId, deliveryDate, deliveryAddress, message = "" } = req.body;
  const id = oid(itemId); if (!id) return bad(res, "Invalid item id");
  if (!deliveryAddress?.trim()) return bad(res, "Delivery address is required");
  const date = new Date(deliveryDate);
  if (isNaN(date) || date < new Date(new Date().toDateString())) return bad(res, "Choose a valid future delivery date");
  const item = await col("menuItems").findOne({ _id: id, status: "approved" });
  if (!item) return bad(res, "This item is not available for ordering", 404);
  if (String(item.vendorId) === String(req.user._id)) return bad(res, "You cannot order your own item", 403);
  const dup = await col("orders").findOne({ itemId: id, customerId: req.user._id, deliveryDate: date, status: { $in: ["pending", "accepted"] } });
  if (dup) return bad(res, "You already have an active order for this item on that date", 409);
  const doc = { itemId: id, vendorId: item.vendorId, customerId: req.user._id, deliveryDate: date, deliveryAddress: deliveryAddress.trim(), message: String(message).slice(0, 500), status: "pending", createdAt: new Date() };
  const { insertedId } = await col("orders").insertOne(doc);
  res.status(201).json({ _id: insertedId, message: "Order placed" });
}));

r.get("/orders/mine", customer, wrap(async (req, res) =>
  res.json(await withOrderInfo(await col("orders").find({ customerId: req.user._id }).sort({ createdAt: -1 }).toArray()))));

r.get("/orders/stats", customer, wrap(async (req, res) => {
  const rows = await col("orders").aggregate([{ $match: { customerId: req.user._id } }, { $group: { _id: "$status", n: { $sum: 1 } } }]).toArray();
  const s = Object.fromEntries(rows.map((x) => [x._id, x.n]));
  res.json({ total: rows.reduce((a, x) => a + x.n, 0), pending: s.pending || 0, accepted: s.accepted || 0, rejected: s.rejected || 0 });
}));

r.patch("/orders/:id/cancel", customer, wrap(async (req, res) => {
  const id = oid(req.params.id); if (!id) return bad(res, "Invalid order id");
  const result = await col("orders").updateOne({ _id: id, customerId: req.user._id, status: "pending" }, { $set: { status: "cancelled" } });
  if (!result.matchedCount) return bad(res, "Only your own pending orders can be cancelled", 409);
  res.json({ message: "Order cancelled" });
}));

/* ---------- Admin ---------- */
const admin = [verifyJWT, requireRole("admin")];

r.get("/admin/stats", admin, wrap(async (req, res) => {
  const [users, vendors, customers, items, pendingItems, transactions] = await Promise.all([
    col("user").countDocuments(), col("user").countDocuments({ role: "vendor" }), col("user").countDocuments({ role: "customer" }),
    col("menuItems").countDocuments(), col("menuItems").countDocuments({ status: "pending" }), col("transactions").countDocuments(),
  ]);
  res.json({ users, vendors, customers, items, pendingItems, transactions });
}));

r.get("/admin/users", admin, wrap(async (req, res) => {
  const { q, role } = req.query; const f = {};
  if (role) f.role = role;
  if (q) f.$or = [{ name: { $regex: esc(q), $options: "i" } }, { email: { $regex: esc(q), $options: "i" } }];
  res.json(await col("user").find(f).project({ name: 1, email: 1, image: 1, role: 1, isBlocked: 1, subscriptionPlan: 1, createdAt: 1 }).toArray());
}));

r.patch("/admin/users/:id/block", admin, wrap(async (req, res) => {
  const id = oid(req.params.id); if (!id) return bad(res, "Invalid user id");
  if (String(id) === String(req.user._id)) return bad(res, "You cannot block yourself");
  const target = await col("user").findOne({ _id: id });
  if (!target) return bad(res, "User not found", 404);
  if (target.role === "admin") return bad(res, "Admins cannot be blocked", 403);
  await col("user").updateOne({ _id: id }, { $set: { isBlocked: !!req.body.isBlocked } });
  res.json({ message: req.body.isBlocked ? "User blocked" : "User unblocked" });
}));

r.get("/admin/menu", admin, wrap(async (req, res) => {
  const { q, status, category } = req.query; const f = {};
  if (status) f.status = status; if (category) f.category = category;
  if (q) f.itemName = { $regex: esc(q), $options: "i" };
  res.json(await withVendor(await col("menuItems").find(f).sort({ createdAt: -1 }).toArray()));
}));

r.patch("/admin/menu/:id/status", admin, wrap(async (req, res) => {
  const id = oid(req.params.id); if (!id) return bad(res, "Invalid item id");
  if (!["approved", "rejected", "inactive", "pending"].includes(req.body.status)) return bad(res, "Invalid status");
  const result = await col("menuItems").updateOne({ _id: id }, { $set: { status: req.body.status } });
  if (!result.matchedCount) return bad(res, "Item not found", 404);
  res.json({ message: `Item ${req.body.status}` });
}));

r.delete("/admin/menu/:id", admin, wrap(async (req, res) => {
  const id = oid(req.params.id); if (!id) return bad(res, "Invalid item id");
  await col("menuItems").deleteOne({ _id: id });
  res.json({ message: "Item deleted" });
}));

// Read-only: there is intentionally no PATCH/PUT/DELETE for transactions.
r.get("/admin/transactions", admin, wrap(async (req, res) => {
  const tx = await col("transactions").find().sort({ createdAt: -1 }).toArray();
  const users = await col("user").find({ _id: { $in: tx.map((t) => t.vendorId) } }).toArray();
  const um = Object.fromEntries(users.map((u) => [String(u._id), { name: u.businessName || u.name, email: u.email }]));
  res.json(tx.map((t) => ({ ...t, vendor: um[String(t.vendorId)] })));
}));

/* ---------- Stripe (vendor Premium only) ---------- */
r.post("/payments/checkout", vendor, wrap(async (req, res) => {
  if (isPremium(req.user)) return bad(res, "You are already on Premium", 409);
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
    customer_email: req.user.email,
    // vendorId comes from the verified token, never from the request body
    metadata: { vendorId: String(req.user._id) },
    subscription_data: { metadata: { vendorId: String(req.user._id) } },
    success_url: `${process.env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${process.env.CLIENT_URL}/payment/cancel`,
  });
  res.json({ url: session.url });
}));

// Mounted in index.js with express.raw so the signature can be verified.
export async function stripeWebhook(req, res) {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).send("Invalid signature");
  }
  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object;
      if (s.payment_status === "paid" && s.metadata?.vendorId) {
        const vendorId = new ObjectId(s.metadata.vendorId);
        const sub = s.subscription ? await stripe.subscriptions.retrieve(s.subscription) : null;
        const expires = sub?.current_period_end ? new Date(sub.current_period_end * 1000) : new Date(Date.now() + 30 * 864e5);
        const done = await col("transactions").updateOne(
          { stripeSessionId: s.id },
          { $setOnInsert: { vendorId, plan: "premium", amount: s.amount_total / 100, currency: s.currency, stripeSessionId: s.id, stripeSubscriptionId: s.subscription || null, status: "paid", createdAt: new Date() } },
          { upsert: true });
        if (done.upsertedCount || true) await col("user").updateOne({ _id: vendorId }, { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: expires } });
      }
    }
    if (event.type === "invoice.paid") {
      const sub = await stripe.subscriptions.retrieve(event.data.object.subscription);
      if (sub.metadata?.vendorId) await col("user").updateOne({ _id: new ObjectId(sub.metadata.vendorId) }, { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(sub.current_period_end * 1000) } });
    }
    if (event.type === "customer.subscription.deleted") {
      const v = event.data.object.metadata?.vendorId;
      if (v) await col("user").updateOne({ _id: new ObjectId(v) }, { $set: { subscriptionPlan: "free", subscriptionExpiresAt: null } });
    }
    res.json({ received: true });
  } catch (e) {
    console.error(e);
    res.status(500).send("Webhook handler failed");
  }
}

// Used by the Payment Success page to show a confirmation (read-only; does NOT activate Premium).
r.get("/payments/status", vendor, wrap(async (req, res) => {
  const tx = await col("transactions").findOne({ stripeSessionId: String(req.query.session_id), vendorId: req.user._id });
  res.json({ confirmed: !!tx, plan: isPremium(req.user) ? "premium" : "free" });
}));

export default r;
