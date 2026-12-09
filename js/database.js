import mysql from "mysql2/promise";
import { randomUUID } from "node:crypto";

const databaseName = process.env.MYSQL_DATABASE || "techshift";
if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
  throw new Error("MYSQL_DATABASE may contain only letters, numbers, and underscores.");
}

export const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || "localhost",
  port: Number(process.env.MYSQL_PORT) || 3306,
  user: process.env.MYSQL_USER || "root",
  password: process.env.MYSQL_PASSWORD || "",
  database: databaseName,
  waitForConnections: true,
  connectionLimit: 10,
  charset: "utf8mb4"
});

export async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_accounts (
      id CHAR(36) PRIMARY KEY,
      store_name VARCHAR(160) NOT NULL UNIQUE,
      address VARCHAR(500) NOT NULL,
      email VARCHAR(254) NOT NULL UNIQUE,
      phone VARCHAR(32) NOT NULL,
      prices TEXT NOT NULL,
      verification_channel ENUM('email', 'sms') NOT NULL,
      password_salt CHAR(32) NOT NULL,
      password_hash CHAR(128) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tickets (
      id CHAR(13) PRIMARY KEY,
      customer_name VARCHAR(160) NOT NULL,
      phone VARCHAR(32) NOT NULL,
      email VARCHAR(254) NOT NULL DEFAULT '',
      address VARCHAR(500) NOT NULL DEFAULT '',
      service_center VARCHAR(160) NOT NULL,
      service_center_address VARCHAR(500) NOT NULL DEFAULT '',
      service_center_prices TEXT NOT NULL,
      status ENUM('pending', 'accepted', 'forwarded', 'rejected', 'processed') NOT NULL DEFAULT 'pending',
      completion_percentage TINYINT UNSIGNED NOT NULL DEFAULT 0,
      reason VARCHAR(1000) NULL,
      report TEXT NULL,
      repair_cost DECIMAL(12,2) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX tickets_service_center_status (service_center, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ticket_products (
      ticket_id CHAR(13) NOT NULL,
      position TINYINT UNSIGNED NOT NULL,
      brand VARCHAR(100) NOT NULL,
      type VARCHAR(100) NOT NULL,
      serial VARCHAR(100) NOT NULL DEFAULT '',
      warranty VARCHAR(100) NOT NULL,
      issue VARCHAR(2000) NOT NULL,
      PRIMARY KEY (ticket_id, position),
      CONSTRAINT ticket_products_ticket_fk FOREIGN KEY (ticket_id)
        REFERENCES tickets(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ticket_status (
      ticket_id CHAR(13) NOT NULL,
      customer_name VARCHAR(160) NOT NULL,
      phone VARCHAR(32) NOT NULL,
      email VARCHAR(254) NOT NULL DEFAULT '',
      service_center VARCHAR(160) NOT NULL,
      current_status ENUM('pending', 'accepted', 'forwarded', 'rejected', 'processed') NOT NULL DEFAULT 'pending',
      completion_percentage TINYINT UNSIGNED NOT NULL DEFAULT 0,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      status_message VARCHAR(1000) NULL,
      PRIMARY KEY (ticket_id),
      CONSTRAINT ticket_status_ticket_fk FOREIGN KEY (ticket_id)
        REFERENCES tickets(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ticket_manage (
      ticket_id CHAR(13) NOT NULL,
      service_account_id CHAR(36) NULL,
      assigned_service_center VARCHAR(160) NOT NULL,
      manage_action ENUM('accept', 'reject', 'forward', 'process', 'close') NOT NULL,
      reason VARCHAR(1000) NULL,
      report TEXT NULL,
      repair_cost DECIMAL(12,2) NULL,
      completion_percentage TINYINT UNSIGNED NOT NULL DEFAULT 0,
      managed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      managed_by VARCHAR(160) NOT NULL,
      PRIMARY KEY (ticket_id, managed_at),
      CONSTRAINT ticket_manage_ticket_fk FOREIGN KEY (ticket_id)
        REFERENCES tickets(id) ON DELETE CASCADE,
      CONSTRAINT ticket_manage_account_fk FOREIGN KEY (service_account_id)
        REFERENCES service_accounts(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_center_conversations (
      id CHAR(36) PRIMARY KEY,
      participant_one_id CHAR(36) NOT NULL,
      participant_two_id CHAR(36) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY service_center_conversations_participants (participant_one_id, participant_two_id),
      INDEX service_center_conversations_updated (participant_one_id, updated_at),
      INDEX service_center_conversations_participant_two (participant_two_id, updated_at),
      CONSTRAINT service_center_conversations_one_fk FOREIGN KEY (participant_one_id)
        REFERENCES service_accounts(id) ON DELETE CASCADE,
      CONSTRAINT service_center_conversations_two_fk FOREIGN KEY (participant_two_id)
        REFERENCES service_accounts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_center_messages (
      id CHAR(36) PRIMARY KEY,
      conversation_id CHAR(36) NOT NULL,
      sender_account_id CHAR(36) NOT NULL,
      message_text VARCHAR(1000) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX service_center_messages_conversation_time (conversation_id, created_at, id),
      CONSTRAINT service_center_messages_conversation_fk FOREIGN KEY (conversation_id)
        REFERENCES service_center_conversations(id) ON DELETE CASCADE,
      CONSTRAINT service_center_messages_sender_fk FOREIGN KEY (sender_account_id)
        REFERENCES service_accounts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const [costColumn] = await pool.query("SHOW COLUMNS FROM tickets LIKE 'repair_cost'");
  if (!costColumn.length) {
    await pool.query("ALTER TABLE tickets ADD COLUMN repair_cost DECIMAL(12,2) NULL AFTER report");
  }
  const [serviceAccountColumn] = await pool.query("SHOW COLUMNS FROM tickets LIKE 'service_account_id'");
  if (!serviceAccountColumn.length) {
    await pool.query("ALTER TABLE tickets ADD COLUMN service_account_id CHAR(36) NULL AFTER id");
  }
  await pool.query(`
    UPDATE tickets AS ticket
    INNER JOIN service_accounts AS account ON account.store_name = ticket.service_center
    SET ticket.service_account_id = account.id
    WHERE ticket.service_account_id IS NULL
  `);

  const [serviceAccountIndex] = await pool.query("SHOW INDEX FROM tickets WHERE Key_name = 'tickets_service_account_status'");
  if (!serviceAccountIndex.length) {
    await pool.query("ALTER TABLE tickets ADD INDEX tickets_service_account_status (service_account_id, status)");
  }

  const [serviceAccountConstraint] = await pool.execute(`
    SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
      AND CONSTRAINT_NAME = 'tickets_service_account_fk'
    LIMIT 1
  `);
  if (!serviceAccountConstraint.length) {
    await pool.query(`
      ALTER TABLE tickets ADD CONSTRAINT tickets_service_account_fk
      FOREIGN KEY (service_account_id) REFERENCES service_accounts(id)
    `);
  }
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
  const [rows] = await pool.execute("SELECT * FROM service_accounts WHERE store_name = ? LIMIT 1", [storeName]);
  return accountFromRow(rows[0]);
}

export async function findAccountById(id) {
  const [rows] = await pool.execute("SELECT * FROM service_accounts WHERE id = ? LIMIT 1", [id]);
  return accountFromRow(rows[0]);
}

export async function listServiceCenters() {
  const [rows] = await pool.execute(`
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
  await pool.execute(`
    INSERT INTO service_center_conversations (id, participant_one_id, participant_two_id)
    VALUES (?, ?, ?)
    ON DUPLICATE KEY UPDATE updated_at = updated_at
  `, [randomUUID(), participantOneId, participantTwoId]);
  const [rows] = await pool.execute(`
    SELECT id FROM service_center_conversations
    WHERE participant_one_id = ? AND participant_two_id = ?
    LIMIT 1
  `, [participantOneId, participantTwoId]);
  if (!rows.length) throw new Error("Could not create or retrieve the conversation.");
  return rows[0].id;
}

export async function getConversationsForAccount(accountId) {
  const [rows] = await pool.execute(`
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
      ON peer.id = IF(conversation.participant_one_id = ?, conversation.participant_two_id, conversation.participant_one_id)
    LEFT JOIN service_center_messages AS latest ON latest.id = (
      SELECT message.id FROM service_center_messages AS message
      WHERE message.conversation_id = conversation.id
      ORDER BY message.created_at DESC, message.id DESC
      LIMIT 1
    )
    WHERE conversation.participant_one_id = ? OR conversation.participant_two_id = ?
    ORDER BY conversation.updated_at DESC, conversation.id
  `, [accountId, accountId, accountId]);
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
  const [rows] = await pool.execute(`
    SELECT message.id, message.sender_account_id, message.message_text, message.created_at
    FROM service_center_messages AS message
    INNER JOIN service_center_conversations AS conversation ON conversation.id = message.conversation_id
    WHERE conversation.participant_one_id = ? AND conversation.participant_two_id = ?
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
  const connection = await pool.getConnection();
  const message = { id: randomUUID(), senderAccountId: accountId, text };
  try {
    await connection.beginTransaction();
    await connection.execute(`
      INSERT INTO service_center_messages (id, conversation_id, sender_account_id, message_text)
      VALUES (?, ?, ?, ?)
    `, [message.id, conversationId, message.senderAccountId, message.text]);
    await connection.execute(`
      UPDATE service_center_conversations SET updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?
    `, [conversationId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const [rows] = await pool.execute(`
    SELECT id, sender_account_id, message_text, created_at
    FROM service_center_messages WHERE id = ? LIMIT 1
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
  const [rows] = await pool.execute(`
    SELECT id FROM service_accounts
    WHERE (store_name = ? OR email = ?) AND id <> ?
    LIMIT 1
  `, [storeName, email, excludeId]);
  return rows.length > 0;
}

export async function insertAccount(account) {
  await pool.execute(`
    INSERT INTO service_accounts
      (id, store_name, address, email, phone, prices, verification_channel, password_salt, password_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [account.id, account.storeName, account.address, account.email, account.phone, account.prices,
    account.verificationChannel, account.passwordSalt, account.passwordHash]);
}

export async function updateAccount(account) {
  await pool.execute(`
    UPDATE service_accounts SET store_name = ?, address = ?, email = ?, phone = ?, prices = ? WHERE id = ?
  `, [account.storeName, account.address, account.email, account.phone, account.prices, account.id]);
}

export async function updateAccountPassword(id, passwordSalt, passwordHash) {
  const [result] = await pool.execute(
    "UPDATE service_accounts SET password_salt = ?, password_hash = ? WHERE id = ?",
    [passwordSalt, passwordHash, id]
  );
  return result.affectedRows === 1;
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
  const placeholders = ticketIds.map(() => "?").join(",");
  const [rows] = await pool.execute(`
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
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [accounts] = await connection.execute(
      "SELECT id FROM service_accounts WHERE store_name = ? LIMIT 1",
      [ticket.serviceCenter]
    );
    const serviceAccountId = accounts[0]?.id || null;
    await connection.execute(`
      INSERT INTO tickets
        (id, service_account_id, customer_name, phone, email, address, service_center, service_center_address, service_center_prices)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [ticket.id, serviceAccountId, ticket.customerName, ticket.phone, ticket.email, ticket.address,
      ticket.serviceCenter, ticket.serviceCenterAddress, ticket.serviceCenterPrices]);
    for (const [index, product] of ticket.products.entries()) {
      await connection.execute(`
        INSERT INTO ticket_products (ticket_id, position, brand, type, serial, warranty, issue)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, [ticket.id, index, product.brand, product.type, product.serial, product.warranty, product.issue]);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getTicketById(ticket.id);
}

export async function getTicketById(id) {
  const [rows] = await pool.execute("SELECT * FROM tickets WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) return null;
  const products = await getProducts([id]);
  return ticketFromRows(rows[0], products.get(id) || []);
}

export async function getTicketsForServiceCenter(serviceAccountId, serviceCenterName) {
  const [rows] = await pool.execute(`
    SELECT * FROM tickets
    WHERE service_account_id = ? OR (service_account_id IS NULL AND service_center = ?)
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
    const assignments = entries.map(([key]) => `${columns[key]} = ?`).join(", ");
    await pool.execute(`
      UPDATE tickets SET ${assignments}
      WHERE id = ? AND (service_account_id = ? OR (service_account_id IS NULL AND service_center = ?))
    `, [...entries.map(([, value]) => value), id, serviceAccountId, serviceCenterName]);
  }
  return getTicketById(id);
}
