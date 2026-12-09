import { randomBytes, randomInt, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import express from "express";
import { Pingram } from "pingram";
import {
  accountConflict,
  findAccountById,
  findAccountByStoreName,
  getConversationsForAccount,
  getMessagesBetweenAccounts,
  getTicketById,
  getTicketsForServiceCenter,
  initializeDatabase,
  insertAccount,
  insertServiceCenterMessage,
  insertTicket,
  listServiceCenters,
  pool,
  updateAccount,
  updateAccountPassword,
  updateTicket
} from "./database.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const publicBaseUrl = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`;
const scrypt = promisify(scryptCallback);
const projectDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verifications = new Map();
const sessions = new Map();
const pingram = process.env.PINGRAM_API_KEY ? new Pingram({ apiKey: process.env.PINGRAM_API_KEY }) : null;
const demoServiceCenterNames = new Set(["techfix solutions", "quickrepair hub"]);
const otpLifetimeMs = 5 * 60 * 1000;
const maxOtpAttempts = 5;

app.use(express.json({ limit: "100kb" }));

function publicAccount(account) {
  return {
    id: account.id,
    storeName: account.storeName,
    address: account.address,
    email: account.email,
    phone: account.phone,
    prices: account.prices,
    verificationChannel: account.verificationChannel
  };
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validPhone(phone) {
  return /^\+[1-9]\d{7,14}$/.test(phone);
}

async function sendVerificationCode(channel, destination, code) {
  if (!pingram) {
    throw new Error("Pingram is not configured.");
  }

  if (channel === "email") {
    await pingram.email.send({
      type: "techshift_verification",
      to: destination,
      subject: "Your TechShift verification code",
      html: `<p>Your verification code is <strong>${code}</strong>. It expires in five minutes.</p>`,
      fromName: "TechShift",
      ...(process.env.PINGRAM_FROM_EMAIL ? { fromAddress: process.env.PINGRAM_FROM_EMAIL } : {})
    });
  } else {
    await pingram.sms.send({
      type: "techshift_verification",
      to: destination,
      message: `Your TechShift verification code is ${code}. It expires in five minutes.`
    });
  }

  return "pingram";
}

async function createVerification({ purpose, account, channel }) {
  const id = randomUUID();
  const code = String(randomInt(100000, 1000000));
  const destination = channel === "email" ? account.email : account.phone;
  const deliveryMode = await sendVerificationCode(channel, destination, code);
  verifications.set(id, {
    purpose,
    account,
    channel,
    code,
    attempts: 0,
    expiresAt: Date.now() + otpLifetimeMs
  });
  return {
    challengeId: id,
    channel,
    maskedDestination: channel === "email"
      ? destination.replace(/^(.).+(@.*)$/, "$1***$2")
      : `${destination.slice(0, 3)}••••${destination.slice(-3)}`,
    deliveryMode,
  };
}

function getBearerToken(req) {
  const authorization = req.get("authorization") || "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
}

async function requireSession(req, res, next) {
  const accountId = sessions.get(getBearerToken(req));
  const account = accountId && await findAccountById(accountId);
  if (!account) return res.status(401).json({ error: "Please log in again." });
  req.account = account;
  next();
}

app.get("/api/health", async (req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "ok", service: "TechShift API", storage: "postgres" });
});

app.get("/api/service-centers", async (req, res) => {
  const serviceCenters = (await listServiceCenters())
    .filter(account => !demoServiceCenterNames.has(account.storeName.trim().toLowerCase()))
    .map(publicAccount);
  res.json({ serviceCenters });
});

app.post("/api/auth/register", async (req, res) => {
  const storeName = String(req.body?.storeName || "").trim();
  const address = String(req.body?.address || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const phone = String(req.body?.phone || "").trim();
  const prices = String(req.body?.prices || "").trim();
  const password = String(req.body?.password || "");
  const verificationChannel = req.body?.verificationChannel;

  if (!storeName || !address || !email || !phone || password.length < 8) {
    return res.status(400).json({ error: "Complete all fields and use a password with at least 8 characters." });
  }
  if (!validEmail(email)) return res.status(400).json({ error: "Enter a valid email address." });
  if (!validPhone(phone)) return res.status(400).json({ error: "Enter a phone number in international format, such as +639171234567." });
  if (!["email", "sms"].includes(verificationChannel)) {
    return res.status(400).json({ error: "Choose email or SMS verification." });
  }

  const duplicate = await accountConflict(storeName, email);
  if (duplicate) return res.status(409).json({ error: "An account with that store name or email already exists." });

  const salt = randomBytes(16);
  const passwordHash = await scrypt(password, salt, 64);
  const account = {
    id: randomUUID(),
    storeName,
    address,
    email,
    phone,
    prices,
    verificationChannel,
    passwordSalt: salt.toString("hex"),
    passwordHash: passwordHash.toString("hex")
  };

  try {
    const verification = await createVerification({ purpose: "register", account, channel: verificationChannel });
    res.status(200).json({ success: true, ...verification });
  } catch (error) {
    console.error("Verification delivery failed:", error.message);
    res.status(502).json({ error: "Could not send a verification code. Check your Pingram setup and try again." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const storeName = String(req.body?.storeName || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const account = await findAccountByStoreName(storeName);
  if (!account) return res.status(401).json({ error: "Invalid store name or password." });

  const salt = Buffer.from(account.passwordSalt, "hex");
  const expected = Buffer.from(account.passwordHash, "hex");
  const actual = Buffer.from(await scrypt(password, salt, expected.length));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return res.status(401).json({ error: "Invalid store name or password." });
  }

  try {
    const verification = await createVerification({ purpose: "login", account, channel: account.verificationChannel });
    res.json({ success: true, ...verification });
  } catch (error) {
    console.error("Verification delivery failed:", error.message);
    res.status(502).json({ error: "Could not send a verification code. Check your Pingram setup and try again." });
  }
});

app.post("/api/auth/password-reset", async (req, res) => {
  const storeName = String(req.body?.storeName || "").trim();
  if (!storeName) return res.status(400).json({ error: "Enter the service center's store name." });
  const account = await findAccountByStoreName(storeName);
  if (!account) return res.status(404).json({ error: "No service-center account was found with that store name." });

  try {
    const verification = await createVerification({ purpose: "password-reset", account, channel: "email" });
    res.json({ success: true, ...verification });
  } catch (error) {
    console.error("Password-reset email failed:", error.message);
    res.status(502).json({ error: "Could not send a reset code. Check your Pingram email setup and try again." });
  }
});

app.post("/api/auth/password-reset/verify", async (req, res) => {
  const challengeId = String(req.body?.challengeId || "");
  const code = String(req.body?.code || "");
  const password = String(req.body?.password || "");
  const verification = verifications.get(challengeId);
  if (!verification || verification.purpose !== "password-reset") {
    return res.status(400).json({ error: "Password-reset request not found. Start again." });
  }
  if (Date.now() > verification.expiresAt) {
    verifications.delete(challengeId);
    return res.status(410).json({ error: "Code expired. Start again to get a new code." });
  }
  if (password.length < 8) return res.status(400).json({ error: "Use a password with at least 8 characters." });
  verification.attempts += 1;
  if (verification.attempts > maxOtpAttempts) {
    verifications.delete(challengeId);
    return res.status(429).json({ error: "Too many attempts. Start again to get a new code." });
  }
  if (code !== verification.code) return res.status(400).json({ error: "Incorrect verification code." });

  verifications.delete(challengeId);
  const salt = randomBytes(16);
  const passwordHash = await scrypt(password, salt, 64);
  const updated = await updateAccountPassword(
    verification.account.id,
    salt.toString("hex"),
    passwordHash.toString("hex")
  );
  if (!updated) return res.status(404).json({ error: "Service-center account was not found." });
  for (const [token, accountId] of sessions) {
    if (accountId === verification.account.id) sessions.delete(token);
  }
  res.json({ success: true });
});

app.post("/api/auth/verify", async (req, res) => {
  const challengeId = String(req.body?.challengeId || "");
  const code = String(req.body?.code || "");
  const verification = verifications.get(challengeId);
  if (!verification) return res.status(400).json({ error: "Verification request not found. Start again." });
  if (Date.now() > verification.expiresAt) {
    verifications.delete(challengeId);
    return res.status(410).json({ error: "Code expired. Start again to get a new code." });
  }
  verification.attempts += 1;
  if (verification.attempts > maxOtpAttempts) {
    verifications.delete(challengeId);
    return res.status(429).json({ error: "Too many attempts. Start again to get a new code." });
  }
  if (code !== verification.code) return res.status(400).json({ error: "Incorrect verification code." });

  verifications.delete(challengeId);
  if (verification.purpose === "register") {
    const duplicate = await accountConflict(verification.account.storeName, verification.account.email);
    if (duplicate) return res.status(409).json({ error: "An account with that store name or email already exists." });
    try {
      await insertAccount(verification.account);
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({ error: "An account with that store name or email already exists." });
      }
      throw error;
    }
  }

  const account = verification.account;
  const token = randomBytes(32).toString("hex");
  sessions.set(token, account.id);
  res.json({ success: true, token, account: publicAccount(account) });
});

app.get("/api/account", requireSession, (req, res) => {
  res.json({ account: publicAccount(req.account) });
});

app.put("/api/account", requireSession, async (req, res) => {
  const storeName = String(req.body?.storeName || "").trim();
  const address = String(req.body?.address || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const phone = String(req.body?.phone || "").trim();
  const prices = String(req.body?.prices || "").trim();
  if (!storeName || !address || !validEmail(email) || !validPhone(phone)) {
    return res.status(400).json({ error: "Check the store name, address, email, and international phone number." });
  }
  const duplicate = await accountConflict(storeName, email, req.account.id);
  if (duplicate) return res.status(409).json({ error: "That store name or email is already in use." });

  Object.assign(req.account, { storeName, address, email, phone, prices });
  try {
    await updateAccount(req.account);
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "That store name or email is already in use." });
    }
    throw error;
  }
  res.json({ success: true, account: publicAccount(req.account) });
});

app.get("/api/messages", requireSession, async (req, res) => {
  res.json({ conversations: await getConversationsForAccount(req.account.id) });
});

app.get("/api/messages/:peerAccountId", requireSession, async (req, res) => {
  const peer = await findAccountById(req.params.peerAccountId);
  if (!peer) return res.status(404).json({ error: "Service center not found." });
  if (peer.id === req.account.id) return res.status(400).json({ error: "You cannot message your own service center." });
  res.json({
    peer: publicAccount(peer),
    messages: await getMessagesBetweenAccounts(req.account.id, peer.id)
  });
});

app.post("/api/messages/:peerAccountId", requireSession, async (req, res) => {
  const peer = await findAccountById(req.params.peerAccountId);
  if (!peer) return res.status(404).json({ error: "Service center not found." });
  if (peer.id === req.account.id) return res.status(400).json({ error: "You cannot message your own service center." });
  const text = String(req.body?.text ?? "").trim();
  if (!text) return res.status(400).json({ error: "Enter a message before sending." });
  if (text.length > 1000) return res.status(400).json({ error: "Messages cannot be longer than 1000 characters." });
  const message = await insertServiceCenterMessage(req.account.id, peer.id, text);
  res.status(201).json({ message });
});

function ticketText(value, field, { required = false, maxLength = 1000 } = {}) {
  const text = String(value ?? "").trim();
  if (required && !text) throw new Error(`${field} is required.`);
  if (text.length > maxLength) throw new Error(`${field} is too long.`);
  return text;
}

function buildTicket(body) {
  if (!Array.isArray(body?.products) || body.products.length < 1 || body.products.length > 10) {
    throw new Error("Add between 1 and 10 products to the ticket.");
  }
  return {
    id: `T${randomBytes(6).toString("hex").toUpperCase()}`,
    customerName: ticketText(body.customerName, "Customer name", { required: true, maxLength: 160 }),
    phone: ticketText(body.phone, "Phone number", { required: true, maxLength: 32 }),
    email: ticketText(body.email, "Email address", { maxLength: 254 }),
    address: ticketText(body.address, "Address", { maxLength: 500 }),
    serviceCenter: ticketText(body.serviceCenter, "Service center", { required: true, maxLength: 160 }),
    serviceCenterAddress: ticketText(body.serviceCenterAddress, "Service center address", { maxLength: 500 }),
    serviceCenterPrices: ticketText(body.serviceCenterPrices, "Service center prices", { maxLength: 1000 }),
    products: body.products.map((product, index) => ({
      brand: ticketText(product?.brand, `Product ${index + 1} brand`, { required: true, maxLength: 100 }),
      type: ticketText(product?.type, `Product ${index + 1} type`, { required: true, maxLength: 100 }),
      serial: ticketText(product?.serial, `Product ${index + 1} serial number`, { maxLength: 100 }),
      warranty: ticketText(product?.warranty, `Product ${index + 1} warranty`, { required: true, maxLength: 100 }),
      issue: ticketText(product?.issue, `Product ${index + 1} issue`, { required: true, maxLength: 2000 })
    }))
  };
}

function escapeEmailHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));
}

function ticketStatusUrl(ticketId) {
  const url = new URL("customer_status.html", `${publicBaseUrl.replace(/\/+$/, "")}/`);
  url.searchParams.set("ticketId", ticketId);
  return url.toString();
}

async function sendTicketCodeEmail(ticket) {
  if (!pingram) throw new Error("Pingram is not configured.");

  const statusUrl = escapeEmailHtml(ticketStatusUrl(ticket.id));
  await pingram.email.send({
    type: "techshift_ticket_confirmation",
    to: ticket.email,
    subject: `TechShift ticket ${ticket.id}`,
    html: `<p>Hello ${escapeEmailHtml(ticket.customerName)},</p><p>Your repair ticket has been created for ${escapeEmailHtml(ticket.serviceCenter)}.</p><p>Your ticket code is <strong>${escapeEmailHtml(ticket.id)}</strong>.</p><p>Keep this code to check your ticket status.</p><p><a href="${statusUrl}">Check your ticket status</a></p>`,
    fromName: "TechShift",
    ...(process.env.PINGRAM_FROM_EMAIL ? { fromAddress: process.env.PINGRAM_FROM_EMAIL } : {})
  });
  return "sent";
}

app.post("/api/tickets", async (req, res) => {
  try {
    const ticketData = buildTicket(req.body);
    if (ticketData.email && !validEmail(ticketData.email)) {
      return res.status(400).json({ error: "Enter a valid customer email address." });
    }
    const ticket = await insertTicket(ticketData);
    let emailDelivery = "not-requested";
    if (ticket.email) {
      try {
        emailDelivery = await sendTicketCodeEmail(ticket);
      } catch (error) {
        emailDelivery = "failed";
        console.error("Ticket confirmation email failed:", error.message);
      }
    }
    res.status(201).json({ ticket, emailDelivery });
  } catch (error) {
    if (error instanceof Error && !error.code) return res.status(400).json({ error: error.message });
    throw error;
  }
});

app.get("/api/tickets", requireSession, async (req, res) => {
  res.json({ tickets: await getTicketsForServiceCenter(req.account.id, req.account.storeName) });
});

app.get("/api/tickets/:id", async (req, res) => {
  const ticket = await getTicketById(req.params.id);
  if (!ticket) return res.status(404).json({ error: "Ticket not found." });
  res.json({ ticket });
});

app.patch("/api/tickets/:id", requireSession, async (req, res) => {
  const ticket = await getTicketById(req.params.id);
  const ownsTicket = ticket && (ticket.serviceCenterId === req.account.id || (
    !ticket.serviceCenterId && ticket.serviceCenter.toLowerCase() === req.account.storeName.toLowerCase()
  ));
  if (!ownsTicket) {
    return res.status(404).json({ error: "Ticket not found." });
  }
  const changes = {};
  if (req.body?.status !== undefined) {
    if (!["pending", "accepted", "forwarded", "rejected", "processed"].includes(req.body.status)) {
      return res.status(400).json({ error: "Choose a valid ticket status." });
    }
    changes.status = req.body.status;
  }
  try {
    if (req.body?.reason !== undefined) changes.reason = ticketText(req.body.reason, "Reason", { maxLength: 1000 });
    if (req.body?.report !== undefined) changes.report = ticketText(req.body.report, "Repair report", { maxLength: 4000 });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  if (req.body?.repairCost !== undefined) {
    if (req.body.repairCost === null) {
      changes.repairCost = null;
    } else {
      const value = Number(req.body.repairCost);
      if (!Number.isFinite(value) || value < 0 || value > 1000000000) {
        return res.status(400).json({ error: "Enter a valid repair cost." });
      }
      changes.repairCost = Math.round(value * 100) / 100;
    }
  }
  if (req.body?.completionPercentage !== undefined) {
    const value = Number(req.body.completionPercentage);
    if (!Number.isInteger(value) || value < 0 || value > 100) {
      return res.status(400).json({ error: "Completion must be a whole number from 0 to 100." });
    }
    changes.completionPercentage = value;
  }
  if (!Object.keys(changes).length) return res.status(400).json({ error: "No ticket changes were provided." });
  res.json({
    success: true,
    ticket: await updateTicket(ticket.id, req.account.id, req.account.storeName, changes)
  });
});

app.post("/api/auth/logout", (req, res) => {
  sessions.delete(getBearerToken(req));
  res.json({ success: true });
});

app.use(express.static(projectDirectory));
try {
  await initializeDatabase();
  app.listen(port, () => console.log(`TechShift API running at http://localhost:${port}`));
} catch (error) {
  console.error("Could not connect to PostgreSQL. Check DATABASE_URL or PGHOST, PGPORT, PGUSER, PGPASSWORD, and PGDATABASE.", error.message);
  await pool.end();
  process.exitCode = 1;
}
