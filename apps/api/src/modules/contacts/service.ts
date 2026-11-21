import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../shared/db/client.js";
import { contacts } from "./schema.js";

export interface Contact {
  id: string;
  name: string;
  email: string;
}

/** The studio's contact with this email (emails match ignoring case), created if there is none yet. */
export async function findOrCreateContact(studioId: string, name: string, email: string): Promise<Contact> {
  const [existing] = await db.select({ id: contacts.id, name: contacts.name, email: contacts.email }).from(contacts)
    .where(and(eq(contacts.studioId, studioId), eq(sql`lower(${contacts.email})`, email.toLowerCase())));
  if (existing) return existing;
  const [created] = await db.insert(contacts).values({ studioId, name, email }).returning({ id: contacts.id, name: contacts.name, email: contacts.email });
  return created!;
}

/** The studio's contacts with these ids, by id. */
export async function contactsByIds(studioId: string, ids: string[]): Promise<Map<string, Contact>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: contacts.id, name: contacts.name, email: contacts.email }).from(contacts)
    .where(and(eq(contacts.studioId, studioId), inArray(contacts.id, ids)));
  return new Map(rows.map((row) => [row.id, row]));
}
