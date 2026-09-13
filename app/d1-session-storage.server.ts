import { Session } from "@shopify/shopify-api";
import type { SessionStorage } from "@shopify/shopify-app-session-storage";
import prisma from "./db.server";

type StoredSession = NonNullable<
  Awaited<ReturnType<typeof prisma.session.findUnique>>
>;

/** Shopify session storage without constructor-time database I/O. */
export class D1SessionStorage implements SessionStorage {
  async storeSession(session: Session): Promise<boolean> {
    await prisma.session.upsert({
      where: { id: session.id },
      update: this.sessionToRow(session),
      create: this.sessionToRow(session),
    });
    return true;
  }

  async loadSession(id: string): Promise<Session | undefined> {
    const row = await prisma.session.findUnique({ where: { id } });
    return row ? this.rowToSession(row) : undefined;
  }

  async deleteSession(id: string): Promise<boolean> {
    await prisma.session.deleteMany({ where: { id } });
    return true;
  }

  async deleteSessions(ids: string[]): Promise<boolean> {
    await prisma.session.deleteMany({ where: { id: { in: ids } } });
    return true;
  }

  async findSessionsByShop(shop: string): Promise<Session[]> {
    const rows = await prisma.session.findMany({
      where: { shop },
      take: 25,
      orderBy: [{ expires: "desc" }],
    });
    return rows.map((row) => this.rowToSession(row));
  }

  private sessionToRow(session: Session) {
    const params = session.toObject();
    const user = params.onlineAccessInfo?.associated_user;
    return {
      id: session.id,
      shop: session.shop,
      state: session.state,
      isOnline: session.isOnline,
      scope: session.scope || null,
      expires: session.expires || null,
      accessToken: session.accessToken || "",
      userId: user?.id ? BigInt(user.id) : null,
      firstName: user?.first_name || null,
      lastName: user?.last_name || null,
      email: user?.email || null,
      accountOwner: user?.account_owner || false,
      locale: user?.locale || null,
      collaborator: user?.collaborator || false,
      emailVerified: user?.email_verified || false,
      refreshToken: params.refreshToken || null,
      refreshTokenExpires: params.refreshTokenExpires || null,
    };
  }

  private rowToSession(row: StoredSession): Session {
    const values: Record<string, string | number | boolean> = {
      id: row.id,
      shop: row.shop,
      state: row.state,
      isOnline: row.isOnline,
    };
    if (row.userId !== null) values.userId = String(row.userId);
    if (row.firstName) values.firstName = row.firstName;
    if (row.lastName) values.lastName = row.lastName;
    if (row.email) values.email = row.email;
    if (row.locale) values.locale = row.locale;
    if (row.accountOwner !== null) values.accountOwner = row.accountOwner;
    if (row.collaborator !== null) values.collaborator = row.collaborator;
    if (row.emailVerified !== null) values.emailVerified = row.emailVerified;
    if (row.expires) values.expires = row.expires.getTime();
    if (row.scope) values.scope = row.scope;
    if (row.accessToken) values.accessToken = row.accessToken;
    if (row.refreshToken) values.refreshToken = row.refreshToken;
    if (row.refreshTokenExpires) {
      values.refreshTokenExpires = row.refreshTokenExpires.getTime();
    }
    return Session.fromPropertyArray(Object.entries(values), true);
  }
}
