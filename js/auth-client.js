window.TechShiftApi = {
  async request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const token = sessionStorage.getItem("serviceCenterToken");
    if (token) headers.set("Authorization", `Bearer ${token}`);

    let response;
    try {
      response = await fetch(path, { ...options, headers });
    } catch {
      throw new Error("Cannot reach the TechShift API. Start the server and open this site at http://localhost:3000/service_login.html.");
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error(`The API returned a non-JSON response (HTTP ${response.status}). Open this site through the TechShift server at http://localhost:3000/service_login.html.`);
    }
    if (!response.ok) throw new Error(result.error || "The request could not be completed.");
    return result;
  },

  saveSession(result) {
    sessionStorage.setItem("serviceCenterToken", result.token);
    localStorage.setItem("serviceCenterAccount", JSON.stringify(result.account));
  },

  saveAccount(account) {
    localStorage.setItem("serviceCenterAccount", JSON.stringify(account));
  },

  clearSession() {
    sessionStorage.removeItem("serviceCenterToken");
    localStorage.removeItem("serviceCenterAccount");
  }
};