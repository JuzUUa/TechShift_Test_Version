import pg from "pg";
import { randomUUID } from "node:crypto";

const { Pool } = pg;
const pool = new Pool(process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL, max: 10 }
  : {
      host: process.env.PGHOST || "localhost",
      port: Number(process.env.PGPORT) || 5432,
      user: process.env.PGUSER || "postgres",
      password: process.env.PGPASSWORD || "",
      database: process.env.PGDATABASE || "techshift",
      max: 10
    });

export { pool };

async function queryRows(text, values = []) {
  const result = await pool.query(text, values);
  return result.rows;
}

export async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_accounts (
      id VARCHAR(36) PRIMARY KEY,
      store_name VARCHAR(160) NOT NULL,
      address VARCHAR(500) NOT NULL,
      email VARCHAR(254) NOT NULL,
      phone VARCHAR(32) NOT NULL,
      prices TEXT NOT NULL,
      verification_channel VARCHAR(5) NOT NULL CHECK (verification_channel IN ('email', 'sms')),
      password_salt CHAR(32) NOT NULL,
      password_hash CHAR(128) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS service_accounts_store_name_lower_key
      ON service_accounts (lower(store_name))
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS service_accounts_email_lower_key
      ON service_accounts (lower(email))
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tickets (
      id VARCHAR(13) PRIMARY KEY,
      service_account_id VARCHAR(36) NULL REFERENCES service_accounts(id),
      customer_name VARCHAR(160) NOT NULL,
      phone VARCHAR(32) NOT NULL,
      email VARCHAR(254) NOT NULL DEFAULT '',
      address VARCHAR(500) NOT NULL DEFAULT '',
      service_center VARCHAR(160) NOT NULL,
      service_center_address VARCHAR(500) NOT NULL DEFAULT '',
      service_center_prices TEXT NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'forwarded', 'rejected', 'processed')),
      completion_percentage SMALLINT NOT NULL DEFAULT 0
        CHECK (completion_percentage BETWEEN 0 AND 100),
      reason VARCHAR(1000) NULL,
      report TEXT NULL,
      repair_cost DECIMAL(12,2) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS tickets_service_center_status
      ON tickets (service_center, status)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS tickets_service_account_status
      ON tickets (service_account_id, status)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ticket_products (
      ticket_id VARCHAR(13) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      position SMALLINT NOT NULL CHECK (position >= 0),
      brand VARCHAR(100) NOT NULL,
      type VARCHAR(100) NOT NULL,
      serial VARCHAR(100) NOT NULL DEFAULT '',
      warranty VARCHAR(100) NOT NULL,
      issue VARCHAR(2000) NOT NULL,
      PRIMARY KEY (ticket_id, position)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ticket_status (
      ticket_id VARCHAR(13) PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
      customer_name VARCHAR(160) NOT NULL,
      phone VARCHAR(32) NOT NULL,
      email VARCHAR(254) NOT NULL DEFAULT '',
      service_center VARCHAR(160) NOT NULL,
      current_status VARCHAR(16) NOT NULL DEFAULT 'pending'
        CHECK (current_status IN ('pending', 'accepted', 'forwarded', 'rejected', 'processed')),
      completion_percentage SMALLINT NOT NULL DEFAULT 0
        CHECK (completion_percentage BETWEEN 0 AND 100),
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status_message VARCHAR(1000) NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ticket_manage (
      ticket_id VARCHAR(13) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      service_account_id VARCHAR(36) NULL REFERENCES service_accounts(id) ON DELETE SET NULL,
      assigned_service_center VARCHAR(160) NOT NULL,
      manage_action VARCHAR(8) NOT NULL CHECK (manage_action IN ('accept', 'reject', 'forward', 'process', 'close')),
      reason VARCHAR(1000) NULL,
      report TEXT NULL,
      repair_cost DECIMAL(12,2) NULL,
      completion_percentage SMALLINT NOT NULL DEFAULT 0
        CHECK (completion_percentage BETWEEN 0 AND 100),
      managed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      managed_by VARCHAR(160) NOT NULL,
      PRIMARY KEY (ticket_id, managed_at)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_center_conversations (
      id VARCHAR(36) PRIMARY KEY,
      participant_one_id VARCHAR(36) NOT NULL REFERENCES service_accounts(id) ON DELETE CASCADE,
      participant_two_id VARCHAR(36) NOT NULL REFERENCES service_accounts(id) ON DELETE CASCADE,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT service_center_conversations_participants
        UNIQUE (participant_one_id, participant_two_id)
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS service_center_conversations_updated
      ON service_center_conversations (participant_one_id, updated_at)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS service_center_conversations_participant_two
      ON service_center_conversations (participant_two_id, updated_at)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_center_messages (
      id VARCHAR(36) PRIMARY KEY,
      conversation_id VARCHAR(36) NOT NULL
        REFERENCES service_center_conversations(id) ON DELETE CASCADE,
      sender_account_id VARCHAR(36) NOT NULL REFERENCES service_accounts(id) ON DELETE CASCADE,
      message_text VARCHAR(1000) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS service_center_messages_conversation_time_order
      ON service_center_messages (conversation_id, created_at, id)
  `);
  await pool.query(`
    UPDATE tickets AS ticket
    SET service_account_id = account.id
    FROM service_accounts AS account
    WHERE lower(account.store_name) = lower(ticket.service_center)
      AND ticket.service_account_id IS NULL
  `);
}

function accountFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    storeName: row.store_name,
    address: row.address,
    email: row.email,
    phone: row.phone,
    prices: row.prices,
    verificationChannel: row.verification_channel,
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash
  };
}

export async function findAccountByStoreName(storeName) {
  const rows = await queryRows("SELECT * FROM service_accounts WHERE lower(store_name) = lower($1) LIMIT 1", [storeName]);
  return accountFromRow(rows[0]);
}

export async function findAccountById(id) {
  const rows = await queryRows("SELECT * FROM service_accounts WHERE id = $1 LIMIT 1", [id]);
  return accountFromRow(rows[0]);
}

export async function listServiceCenters() {
  const rows = await queryRows(`
    SELECT id, store_name, address, email, phone, prices, verification_channel
    FROM service_accounts ORDER BY store_name
  `);
  return rows.map(accountFromRow);
}

function orderedParticipants(accountId, peerAccountId) {
  return accountId < peerAccountId
    ? [accountId, peerAccountId]
    : [peerAccountId, accountId];
}

async function getOrCreateConversation(accountId, peerAccountId) {
  const [participantOneId, participantTwoId] = orderedParticipants(accountId, peerAccountId);
  await pool.query(`
    INSERT INTO service_center_conversations (id, participant_one_id, participant_two_id)
    VALUES ($1, $2, $3)
    ON CONFLICT (participant_one_id, participant_two_id) DO NOTHING
  `, [randomUUID(), participantOneId, participantTwoId]);
  const rows = await queryRows(`
    SELECT id FROM service_center_conversations
    WHERE participant_one_id = $1 AND participant_two_id = $2
    LIMIT 1
  `, [participantOneId, participantTwoId]);
  if (!rows.length) throw new Error("Could not create or retrieve the conversation.");
  return rows[0].id;
}

export async function getConversationsForAccount(accountId) {
  const rows = await queryRows(`
    SELECT
      conversation.id AS conversation_id,
      peer.id AS peer_id,
      peer.store_name AS peer_store_name,
      peer.address AS peer_address,
      peer.email AS peer_email,
      peer.phone AS peer_phone,
      peer.prices AS peer_prices,
      conversation.updated_at,
      latest.message_text AS last_message,
      latest.created_at AS last_message_at,
      latest.sender_account_id AS last_sender_account_id
    FROM service_center_conversations AS conversation
    INNER JOIN service_accounts AS peer
      ON peer.id = CASE
        WHEN conversation.participant_one_id = $1 THEN conversation.participant_two_id
        ELSE conversation.participant_one_id
      END
    LEFT JOIN service_center_messages AS latest ON latest.id = (
      SELECT message.id FROM service_center_messages AS message
      WHERE message.conversation_id = conversation.id
      ORDER BY message.created_at DESC, message.id DESC
      LIMIT 1
    )
    WHERE conversation.participant_one_id = $1 OR conversation.participant_two_id = $1
    ORDER BY conversation.updated_at DESC, conversation.id
  `, [accountId]);
  return rows.map(row => ({
    id: row.conversation_id,
    peer: {
      id: row.peer_id,
      storeName: row.peer_store_name,
      address: row.peer_address,
      email: row.peer_email,
      phone: row.peer_phone,
      prices: row.peer_prices
    },
    lastMessage: row.last_message,
    lastMessageAt: row.last_message_at,
    lastSenderAccountId: row.last_sender_account_id,
    updatedAt: row.updated_at
  }));
}

export async function getMessagesBetweenAccounts(accountId, peerAccountId) {
  const [participantOneId, participantTwoId] = orderedParticipants(accountId, peerAccountId);
  const rows = await queryRows(`
    SELECT message.id, message.sender_account_id, message.message_text, message.created_at
    FROM service_center_messages AS message
    INNER JOIN service_center_conversations AS conversation ON conversation.id = message.conversation_id
    WHERE conversation.participant_one_id = $1 AND conversation.participant_two_id = $2
    ORDER BY message.created_at, message.id
  `, [participantOneId, participantTwoId]);
  return rows.map(row => ({
    id: row.id,
    senderAccountId: row.sender_account_id,
    text: row.message_text,
    createdAt: row.created_at
  }));
}

export async function insertServiceCenterMessage(accountId, peerAccountId, text) {
  const conversationId = await getOrCreateConversation(accountId, peerAccountId);
  const client = await pool.connect();
  const message = { id: randomUUID(), senderAccountId: accountId, text };
  try {
    await client.query("BEGIN");
    await client.query(`
      INSERT INTO service_center_messages (id, conversation_id, sender_account_id, message_text)
      VALUES ($1, $2, $3, $4)
    `, [message.id, conversationId, message.senderAccountId, message.text]);
    await client.query(`
      UPDATE service_center_conversations SET updated_at = CURRENT_TIMESTAMP(3) WHERE id = $1
    `, [conversationId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  const rows = await queryRows(`
    SELECT id, sender_account_id, message_text, created_at
    FROM service_center_messages WHERE id = $1 LIMIT 1
  `, [message.id]);
  const row = rows[0];
  if (!row) throw new Error("The message was sent but could not be retrieved.");
  return {
    id: row.id,
    senderAccountId: row.sender_account_id,
    text: row.message_text,
    createdAt: row.created_at
  };
}

export async function accountConflict(storeName, email, excludeId = "") {
  const rows = await queryRows(`
    SELECT id FROM service_accounts
    WHERE (lower(store_name) = lower($1) OR lower(email) = lower($2)) AND id <> $3
    LIMIT 1
  `, [storeName, email, excludeId]);
  return rows.length > 0;
}

export async function insertAccount(account) {
  await pool.query(`
    INSERT INTO service_accounts
      (id, store_name, address, email, phone, prices, verification_channel, password_salt, password_hash)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  `, [account.id, account.storeName, account.address, account.email, account.phone, account.prices,
    account.verificationChannel, account.passwordSalt, account.passwordHash]);
}

export async function updateAccount(account) {
  await pool.query(`
    UPDATE service_accounts SET store_name = $1, address = $2, email = $3, phone = $4, prices = $5 WHERE id = $6
  `, [account.storeName, account.address, account.email, account.phone, account.prices, account.id]);
}

export async function updateAccountPassword(id, passwordSalt, passwordHash) {
  const result = await pool.query(
    "UPDATE service_accounts SET password_salt = $1, password_hash = $2 WHERE id = $3",
    [passwordSalt, passwordHash, id]
  );
  return result.rowCount === 1;
}

function ticketFromRows(row, products) {
  return {
    id: row.id,
    customerName: row.customer_name,
    phone: row.phone,
    email: row.email,
    address: row.address,
    products,
    brand: products[0]?.brand || "",
    type: products[0]?.type || "",
    serial: products[0]?.serial || "",
    warranty: products[0]?.warranty || "",
    issue: products[0]?.issue || "",
    serviceCenterId: row.service_account_id,
    serviceCenter: row.service_center,
    serviceCenterAddress: row.service_center_address,
    serviceCenterPrices: row.service_center_prices,
    status: row.status,
    completionPercentage: row.completion_percentage,
    reason: row.reason,
    report: row.report,
    repairCost: row.repair_cost === null ? null : Number(row.repair_cost),
    createdAt: row.created_at
  };
}

async function getProducts(ticketIds) {
  if (!ticketIds.length) return new Map();
  const placeholders = ticketIds.map((_, index) => `$${index + 1}`).join(",");
  const rows = await queryRows(`
    SELECT ticket_id, brand, type, serial, warranty, issue
    FROM ticket_products WHERE ticket_id IN (${placeholders}) ORDER BY ticket_id, position
  `, ticketIds);
  const productsByTicket = new Map();
  for (const row of rows) {
    if (!productsByTicket.has(row.ticket_id)) productsByTicket.set(row.ticket_id, []);
    productsByTicket.get(row.ticket_id).push({
      brand: row.brand,
      type: row.type,
      serial: row.serial,
      warranty: row.warranty,
      issue: row.issue
    });
  }
  return productsByTicket;
}

export async function insertTicket(ticket) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const accounts = await client.query(
      "SELECT id FROM service_accounts WHERE lower(store_name) = lower($1) LIMIT 1",
      [ticket.serviceCenter]
    );
    const serviceAccountId = accounts.rows[0]?.id || null;
    await client.query(`
      INSERT INTO tickets
        (id, service_account_id, customer_name, phone, email, address, service_center, service_center_address, service_center_prices)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [ticket.id, serviceAccountId, ticket.customerName, ticket.phone, ticket.email, ticket.address,
      ticket.serviceCenter, ticket.serviceCenterAddress, ticket.serviceCenterPrices]);
    for (const [index, product] of ticket.products.entries()) {
      await client.query(`
        INSERT INTO ticket_products (ticket_id, position, brand, type, serial, warranty, issue)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [ticket.id, index, product.brand, product.type, product.serial, product.warranty, product.issue]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return getTicketById(ticket.id);
}

export async function getTicketById(id) {
  const rows = await queryRows("SELECT * FROM tickets WHERE id = $1 LIMIT 1", [id]);
  if (!rows.length) return null;
  const products = await getProducts([id]);
  return ticketFromRows(rows[0], products.get(id) || []);
}

export async function getTicketsForServiceCenter(serviceAccountId, serviceCenterName) {
  const rows = await queryRows(`
    SELECT * FROM tickets
    WHERE service_account_id = $1 OR (service_account_id IS NULL AND lower(service_center) = lower($2))
    ORDER BY created_at DESC
  `, [serviceAccountId, serviceCenterName]);
  const products = await getProducts(rows.map(row => row.id));
  return rows.map(row => ticketFromRows(row, products.get(row.id) || []));
}

export async function updateTicket(id, serviceAccountId, serviceCenterName, changes) {
  const columns = {
    status: "status",
    reason: "reason",
    report: "report",
    repairCost: "repair_cost",
    completionPercentage: "completion_percentage"
  };
  const entries = Object.entries(changes).filter(([key]) => columns[key]);
  if (entries.length) {
    const assignments = entries.map(([key], index) => `${columns[key]} = $${index + 1}`).join(", ");
    const idParameter = entries.length + 1;
    await pool.query(`
      UPDATE tickets SET ${assignments}
      WHERE id = $${idParameter} AND (
        service_account_id = $${idParameter + 1}
        OR (service_account_id IS NULL AND lower(service_center) = lower($${idParameter + 2}))
      )
    `, [...entries.map(([, value]) => value), id, serviceAccountId, serviceCenterName]);
  }
  return getTicketById(id);
}
