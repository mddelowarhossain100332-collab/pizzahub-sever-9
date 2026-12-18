import { MongoClient, ObjectId } from "mongodb";

const client = new MongoClient(process.env.MONGODB_URI);
let db;

export async function connectDB() {
  await client.connect();
  db = client.db(process.env.DB_NAME || "pizzahub");
  await db.collection("transactions").createIndex({ stripeSessionId: 1 }, { unique: true });
  return db;
}
// "user" is the collection Better Auth manages (name, email, image, role, isBlocked, ...)
export const col = (name) => db.collection(name);
export const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
export { ObjectId };
