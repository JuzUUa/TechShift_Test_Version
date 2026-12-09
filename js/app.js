const demoCenterIds = new Set(["techfix", "quickrepair"]);
const demoCenterNames = new Set(["techfix solutions", "quickrepair hub"]);

function isDemoServiceCenter(center) {
  return demoCenterIds.has(String(center.id || "").toLowerCase())
    || demoCenterNames.has(String(center.name || center.storeName || "").trim().toLowerCase());
}

function getServiceCenterDirectory() {
  const centers = [];

  function mergeCenter(center) {
    if (!center || !center.name) return;
    const name = String(center.name).trim();
    if (isDemoServiceCenter(center)) return;
    const existingIndex = centers.findIndex(item => item.name.toLowerCase() === String(center.name).trim().toLowerCase());
    const existing = existingIndex >= 0 ? centers[existingIndex] : {};
    const merged = {
      ...existing,
      ...center,
      id: center.id || existing.id || `center-${centers.length}`,
      name,
      address: center.address || existing.address || "Address not provided",
      phone: center.phone || existing.phone || "",
      email: center.email || existing.email || "",
      prices: center.prices || existing.prices || "Price list not provided; contact the center for a quote."
    };
    if (existingIndex >= 0) centers[existingIndex] = merged;
    else centers.push(merged);
  }

  try {
    const savedCenters = JSON.parse(localStorage.getItem("serviceListCenters") || "[]");
    if (Array.isArray(savedCenters)) savedCenters.forEach(mergeCenter);
  } catch {
    // Ignore malformed optional directory data.
  }

  try {
    const account = JSON.parse(localStorage.getItem("serviceCenterAccount") || "null");
    if (account?.storeName) {
      mergeCenter({
        id: "service-account",
        name: account.storeName,
        address: account.address,
        phone: account.phone,
        email: account.email,
        prices: account.prices
      });
    }
  } catch {
    // Ignore malformed optional account data.
  }

  return centers;
}

async function getAvailableServiceCenters() {
  const centers = getServiceCenterDirectory();
  try {
    const response = await fetch("/api/service-centers");
    if (!response.ok) return centers;
    const result = await response.json();
    for (const account of result.serviceCenters || []) {
      if (isDemoServiceCenter(account)) continue;
      const center = {
        id: account.id,
        name: account.storeName,
        address: account.address,
        phone: account.phone,
        email: account.email,
        prices: account.prices
      };
      const existingIndex = centers.findIndex(item => item.name.toLowerCase() === center.name.toLowerCase());
      if (existingIndex >= 0) centers[existingIndex] = { ...centers[existingIndex], ...center };
      else centers.push(center);
    }
  } catch {
    // Keep locally available centers if the API cannot be reached.
  }
  return centers;
}

async function ticketApiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const token = sessionStorage.getItem("serviceCenterToken");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response;
  try {
    response = await fetch(path, { ...options, headers });
  } catch {
    throw new Error("Cannot reach the TechShift API. Start the server and open this page through http://localhost:3000.");
  }
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "The ticket request could not be completed.");
    error.status = response.status;
    throw error;
  }
  return result;
}

async function createTicket(data) {
  return ticketApiRequest("/api/tickets", { method: "POST", body: JSON.stringify(data) });
}

async function searchTicketById(ticketId) {
  try {
    const result = await ticketApiRequest(`/api/tickets/${encodeURIComponent(ticketId)}`);
    return result.ticket;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function updateTicketStatus(ticketId, newStatus, extra = {}) {
  const result = await ticketApiRequest(`/api/tickets/${encodeURIComponent(ticketId)}`, {
    method: "PATCH",
    body: JSON.stringify({ status: newStatus, ...extra })
  });
  return result.ticket;
}

const ticketStatuses = ["pending", "accepted", "forwarded", "rejected", "processed"];

function escapeTicketValue(value) {
  return String(value ?? "").replace(/[&<>"]/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;"
  }[character]));
}

async function getStoredTickets() {
  const result = await ticketApiRequest("/api/tickets");
  return result.tickets;
}

async function renderServiceTickets() {
  let tickets;
  try {
    tickets = await getStoredTickets();
  } catch (error) {
    ticketStatuses.forEach(status => {
      const list = document.getElementById(status);
      if (list) list.innerHTML = `<p>${escapeTicketValue(error.message)}</p>`;
    });
    return [];
  }

  ticketStatuses.forEach(status => {
    const list = document.getElementById(status);
    if (!list) return;

    const matchingTickets = tickets.filter(ticket => ticket.status === status);
    list.innerHTML = matchingTickets.length ? matchingTickets.map(ticket => `
      <div class="ticket">
        <div>
          <h3>Ticket #${escapeTicketValue(ticket.id)}</h3>
          <p><strong>Devices:</strong> ${escapeTicketValue((ticket.products || [{ brand: ticket.brand, type: ticket.type }]).map(product => `${product.brand} ${product.type}`).join(", "))}</p>
          <p><strong>Issues:</strong> ${escapeTicketValue((ticket.products || [{ issue: ticket.issue }]).map(product => product.issue).filter(Boolean).join("; "))}</p>
        </div>
        <button class="view-btn" data-ticket-id="${escapeTicketValue(ticket.id)}">View</button>
      </div>
    `).join("") : "<p>No tickets in this category.</p>";
  });
  return tickets;
}

function initializeServiceTabs() {
  if (!document.querySelector(".tabs") || !document.getElementById("popup")) return;

  let currentTicketId = null;
  let currentStatus = null;
  let currentTickets = [];
  let savedProgressValue = null;
  const tabs = document.querySelectorAll(".tab");
  const lists = document.querySelectorAll(".ticket-list");
  const popup = document.getElementById("popup");
  const extraForms = document.getElementById("extra-forms");
  const actionButtons = {
    accept: document.querySelector(".accept-btn"),
    reject: document.querySelector(".reject-btn"),
    forward: document.querySelector(".forward-btn"),
    process: document.querySelector(".process-btn"),
    close: document.querySelector(".close-btn")
  };
  function setActionButtons(status, reasonFormOpen = false) {
    actionButtons.accept.hidden = reasonFormOpen || status !== "pending";
    actionButtons.reject.hidden = reasonFormOpen || status !== "pending";
    actionButtons.forward.hidden = reasonFormOpen || status !== "pending";
    actionButtons.process.hidden = reasonFormOpen || status !== "accepted";
    actionButtons.close.hidden = false;
  }

  function renderProcessForm() {
    if (currentStatus !== "accepted") {
      extraForms.innerHTML = "";
      return;
    }

    extraForms.innerHTML = `
      <div class="repair-completion-form">
        <label for="repairReport">Repair summary</label>
        <textarea id="repairReport" maxlength="4000" rows="5" placeholder="Describe the work completed and any relevant repair details..." required></textarea>
        <label for="repairCost">Repair cost (optional)</label>
        <div class="repair-cost-control">
          <span aria-hidden="true">₱</span>
          <input id="repairCost" type="number" min="0" max="1000000000" step="0.01" inputmode="decimal" placeholder="0.00">
        </div>
        <p id="repairProcessMessage" role="status" aria-live="polite"></p>
      </div>
    `;
  }

  function showReasonForm(destinationStatus) {
    const action = destinationStatus === "rejected" ? "rejection" : "forwarding";
    const actionTitle = destinationStatus === "rejected" ? "Reject" : "Forward";
    extraForms.innerHTML = `
      <form class="ticket-reason-form" id="ticketReasonForm">
        <label for="ticketReason">Reason for ${action}</label>
        <textarea id="ticketReason" name="reason" rows="4" maxlength="1000" placeholder="Enter the reason for ${action} this ticket..." required></textarea>
        <p class="ticket-reason-hint">This reason will be included with the ticket update.</p>
        <div class="ticket-reason-actions">
          <button type="button" class="reason-cancel-btn">Cancel</button>
          <button type="submit" class="reason-confirm-btn ${destinationStatus}-reason-confirm-btn">Confirm ${actionTitle}</button>
        </div>
      </form>
    `;
    setActionButtons(currentStatus, true);
    const reasonForm = document.getElementById("ticketReasonForm");
    const reasonInput = document.getElementById("ticketReason");
    reasonInput.focus();
    reasonForm.addEventListener("submit", event => {
      event.preventDefault();
      const reason = reasonInput.value.trim();
      if (!reason) {
        reasonInput.setCustomValidity("Enter a reason before confirming.");
        reasonInput.reportValidity();
        return;
      }
      moveTicket(destinationStatus, { reason });
    });
    reasonInput.addEventListener("input", () => reasonInput.setCustomValidity(""));
    reasonForm.querySelector(".reason-cancel-btn").addEventListener("click", () => {
      renderProcessForm();
      setActionButtons(currentStatus);
    });
  }

  function showStatus(status) {
    tabs.forEach(tab => tab.classList.toggle("active", tab.dataset.tab === status));
    lists.forEach(list => {
      list.style.display = list.id === status ? "block" : "none";
    });
  }

  function openTicket(ticketId) {
    const ticket = currentTickets.find(item => item.id === ticketId);
    if (!ticket) return;

    currentTicketId = ticket.id;
    currentStatus = ticket.status;
    const products = ticket.products || [{
      brand: ticket.brand,
      type: ticket.type,
      serial: ticket.serial,
      warranty: ticket.warranty,
      issue: ticket.issue
    }];
    const completionPercentage = Number.isFinite(Number(ticket.completionPercentage))
      ? Math.min(100, Math.max(0, Number(ticket.completionPercentage)))
      : ticket.status === "processed" ? 100 : 0;
    savedProgressValue = completionPercentage;
    document.getElementById("ticket-id").textContent = "Ticket #" + ticket.id;
    document.getElementById("ticket-details").innerHTML = `
      <section class="preview-section" aria-labelledby="serviceCustomerDetails">
        <h3 id="serviceCustomerDetails">Customer details</h3>
        <dl class="preview-grid">
          <div class="preview-field"><dt>Name</dt><dd>${escapeTicketValue(ticket.customerName) || "Not provided"}</dd></div>
          <div class="preview-field"><dt>Phone</dt><dd>${escapeTicketValue(ticket.phone) || "Not provided"}</dd></div>
          <div class="preview-field"><dt>Email</dt><dd>${escapeTicketValue(ticket.email) || "Not provided"}</dd></div>
          <div class="preview-field"><dt>Address</dt><dd>${escapeTicketValue(ticket.address) || "Not provided"}</dd></div>
        </dl>
      </section>
      <section class="preview-section preview-products" aria-labelledby="serviceProductsTitle">
        <h3 id="serviceProductsTitle">Products to repair</h3>
        ${products.map((product, index) => `
          <article class="preview-product">
            <div class="preview-product-heading"><span>Product ${index + 1}</span><h4>${escapeTicketValue(product.brand)} ${escapeTicketValue(product.type)}</h4></div>
            <dl class="preview-grid">
              <div class="preview-field"><dt>Serial number</dt><dd>${escapeTicketValue(product.serial) || "Not provided"}</dd></div>
              <div class="preview-field"><dt>Warranty</dt><dd>${escapeTicketValue(product.warranty) || "Not provided"}</dd></div>
              <div class="preview-field preview-issue"><dt>Issue</dt><dd>${escapeTicketValue(product.issue) || "Not provided"}</dd></div>
            </dl>
          </article>
        `).join("")}
      </section>
      <section class="preview-section service-repair-status" aria-labelledby="serviceRepairProgressTitle">
        <div class="repair-progress-heading">
          <h3 id="serviceRepairProgressTitle">Repair progress</h3>
          <strong>${completionPercentage}%</strong>
        </div>
        <progress class="repair-progress-bar" value="${completionPercentage}" max="100" aria-label="Repair completion"></progress>
        ${ticket.status === "accepted" ? `
          <label class="repair-progress-control-label" for="repairProgressInput">Adjust repair progress</label>
          <div class="repair-progress-slider-control">
            <input id="repairProgressInput" type="range" min="0" max="100" step="1" value="${completionPercentage}" aria-label="Adjust repair progress">
            <output id="repairProgressValue" for="repairProgressInput">${completionPercentage}%</output>
          </div>
          <button type="button" id="saveRepairProgressButton" class="repair-progress-save-btn">Save progress</button>
          <p id="repairProgressMessage" role="status" aria-live="polite">Progress saved.</p>
        ` : ""}
        <p><strong>Status:</strong> ${escapeTicketValue(ticket.status)}</p>
        ${ticket.serviceCenter ? `<p><strong>Service center:</strong> ${escapeTicketValue(ticket.serviceCenter)}</p>` : ""}
        ${ticket.report ? `<p><strong>Repair report:</strong> ${escapeTicketValue(ticket.report)}</p>` : ""}
        ${ticket.repairCost !== null && ticket.repairCost !== undefined ? `<p><strong>Repair cost:</strong> ${new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(ticket.repairCost)}</p>` : ""}
      </section>
    `;
    const progressInput = document.getElementById("repairProgressInput");
    if (progressInput) {
      progressInput.addEventListener("input", () => {
        const value = Number(progressInput.value);
        document.querySelector(".repair-progress-heading strong").textContent = `${value}%`;
        document.querySelector(".repair-progress-bar").value = value;
        document.getElementById("repairProgressValue").value = `${value}%`;
        const message = document.getElementById("repairProgressMessage");
        message.textContent = value === savedProgressValue ? "Progress saved." : "Unsaved progress.";
      });
      document.getElementById("saveRepairProgressButton").addEventListener("click", async event => {
        const button = event.currentTarget;
        const message = document.getElementById("repairProgressMessage");
        const value = Number(progressInput.value);
        button.disabled = true;
        message.textContent = "Saving progress...";
        try {
          await updateTicketStatus(currentTicketId, currentStatus, { completionPercentage: value });
          savedProgressValue = value;
          message.textContent = "Progress saved.";
        } catch (error) {
          message.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      });
    }
    renderProcessForm();
    setActionButtons(ticket.status);
    popup.style.display = "flex";
  }

  function closeTicket() {
    popup.style.display = "none";
    currentTicketId = null;
    currentStatus = null;
  }

  async function moveTicket(newStatus, extra = {}) {
    if (!currentTicketId) return;
    try {
      await updateTicketStatus(currentTicketId, newStatus, extra);
    } catch (error) {
      const message = document.createElement("p");
      message.textContent = error.message;
      extraForms.replaceChildren(message);
      return;
    }
    closeTicket();
    currentTickets = await renderServiceTickets();
    showStatus(newStatus);
  }

  tabs.forEach(tab => tab.addEventListener("click", () => showStatus(tab.dataset.tab)));
  document.querySelectorAll(".ticket-list").forEach(list => list.addEventListener("click", event => {
    const button = event.target.closest("[data-ticket-id]");
    if (button) openTicket(button.dataset.ticketId);
  }));
  actionButtons.accept.addEventListener("click", () => moveTicket("accepted"));
  actionButtons.reject.addEventListener("click", () => showReasonForm("rejected"));
  actionButtons.forward.addEventListener("click", () => showReasonForm("forwarded"));
  document.querySelector(".process-btn").addEventListener("click", () => {
    const reportInput = document.getElementById("repairReport");
    const costInput = document.getElementById("repairCost");
    const message = document.getElementById("repairProcessMessage");
    const report = reportInput.value.trim();
    const rawCost = costInput.value.trim();
    const repairCost = rawCost ? Number(rawCost) : null;
    if (!report) {
      message.textContent = "Add a short repair summary before processing this ticket.";
      reportInput.focus();
      return;
    }
    if (rawCost && (!Number.isFinite(repairCost) || repairCost < 0 || repairCost > 1000000000 || !costInput.checkValidity())) {
      message.textContent = "Enter a valid repair cost, or leave it blank.";
      costInput.focus();
      return;
    }
    moveTicket("processed", {
      report,
      repairCost: repairCost === null ? null : Math.round(repairCost * 100) / 100,
      completionPercentage: 100
    });
  });
  document.querySelector(".close-btn").addEventListener("click", closeTicket);

  renderServiceTickets().then(tickets => {
    currentTickets = tickets;
  });
  showStatus(currentStatus || "pending");
}

document.addEventListener("DOMContentLoaded", initializeServiceTabs);
