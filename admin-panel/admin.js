const tokenKey = "synapse-admin-token";
const loginView = document.querySelector("#login-view");
const dashboard = document.querySelector("#dashboard");
const loginMessage = document.querySelector("#login-message");
const dashboardMessage = document.querySelector("#dashboard-message");
const logoutButton = document.querySelector("#logout");
const referralPageSize = 50;
let referralPage = 1;
let whatsappTemplateCache = [];
let gymsCache = [];

const money = (value) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value || 0);
const date = (value) => value ? new Date(value).toLocaleDateString() : "-";
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const describeError = (error) => `${error.message}${/^P\d{4}$/.test(error.code || "") ? ` (${error.code})` : ""}`;

async function api(path, options = {}) {
  const token = sessionStorage.getItem(tokenKey);
  const response = await fetch(`/api/v1/admin${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = payload.code;
    throw error;
  }
  return payload;
}

function showLogin(message = "") {
  dashboard.classList.add("hidden");
  loginView.classList.remove("hidden");
  logoutButton.classList.add("hidden");
  loginMessage.textContent = message;
}

function showDashboard() {
  loginView.classList.add("hidden");
  dashboard.classList.remove("hidden");
  logoutButton.classList.remove("hidden");
}

function renderStats(data) {
  const stats = [
    ["Gyms", data.gyms], ["Active subscriptions", data.activeGyms], ["Trial gyms", data.trialGyms],
    ["Pending gyms", data.pendingGyms], ["Expired gyms", data.expiredGyms], ["Suspended gyms", data.suspendedGyms],
    ["Deleted gyms", data.deletedGyms], ["Total users", data.users], ["Active members", data.members],
    ["Synapse revenue", money(data.synapseRevenue)], ["Gym collections", money(data.gymCollections)],
    ["Pending / overdue invoices", data.openInvoices], ["Failed gym payments", data.failedPayments],
    ["Processed refunds", money(data.processedRefunds)],
  ];
  document.querySelector("#stats").innerHTML = stats.map(([label, value]) => `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
}

function renderGyms(gyms) {
  gymsCache = gyms;
  const search = document.querySelector("#gyms-search").value.trim().toLowerCase();
  const visibleGyms = gyms.filter((gym) =>
    [gym.id, gym.name, gym.owner?.username, gym.owner?.email]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(search),
  );
  document.querySelector("#gyms-table").innerHTML = visibleGyms.map((gym) => {
    const current = gym.currentSubscription;
    const owner = gym.owner.email || gym.owner.username;
    const ownerGyms = gym.owner.gyms || [];
    const ownerGymSummary = ownerGyms.map((item) =>
      `${item.name} (${item.currentSubscription?.plan?.name || item.subscriptionStatus})`,
    ).join(" · ");
    const state = gym.isDeleted ? "DELETED" : gym.isSuspended ? "SUSPENDED" : gym.subscriptionStatus;
    const freeUsage = `${gym.freeUtilityMessagesUsed} / ${gym.freeUtilityMessagesAllowance}<small>${gym.freeUtilityMessagesRemaining} remaining</small>`;
    const actions = gym.isDeleted ? "-" : `<button class="${gym.isSuspended ? "secondary" : "danger"}" data-gym-status="${escapeHtml(gym.id)}" data-suspended="${!gym.isSuspended}">${gym.isSuspended ? "Restore" : "Suspend"}</button>${current?.status === "TRIALING" ? `<button class="secondary" data-trial="${escapeHtml(gym.id)}">Extend trial</button>` : ""}`;
    return `<tr><td>${escapeHtml(gym.name)}<small>${escapeHtml(owner)} · ${ownerGyms.length} gym${ownerGyms.length === 1 ? "" : "s"} · joined ${date(gym.createdAt)}</small><small>Owner gyms: ${escapeHtml(ownerGymSummary || gym.name)}</small></td><td>${gym.memberCount}</td><td>${escapeHtml(current?.plan?.name || "-")}</td><td>${escapeHtml(state)}<small>period ends ${date(current?.currentPeriodEnd)}</small></td><td>${freeUsage}</td><td>${money(gym.subscriptionRevenue)}</td><td>${money(gym.gymCollections)}</td><td>${actions}</td></tr>`;
  }).join("") || '<tr><td colspan="8">No gyms match this search.</td></tr>';
}

function renderPlans(plans) {
  document.querySelector("#plans-table").innerHTML = plans.map((plan) => `<tr><td>${escapeHtml(plan.name)}</td><td>${money(plan.price)}</td><td>${escapeHtml(plan.billingCycle)}</td><td>${escapeHtml(plan.razorpayId)}</td><td>${plan.isActive ? "Active" : "Inactive"}</td><td><button class="secondary" data-plan="${escapeHtml(plan.id)}" data-active="${!plan.isActive}">${plan.isActive ? "Deactivate" : "Activate"}</button></td></tr>`).join("") || '<tr><td colspan="6">No plans found.</td></tr>';
}

function renderBilling(billing) {
  const paidInvoices = billing.invoices.filter((invoice) => invoice.status === "PAID").slice(0, 20);
  document.querySelector("#recent-invoices").innerHTML = paidInvoices.map((invoice) => `<tr><td>${escapeHtml(invoice.subscription.gym.name)}</td><td>${escapeHtml(invoice.subscription.plan.name)}</td><td>${money(invoice.amount)}</td><td>${escapeHtml(invoice.status)}</td><td>${date(invoice.paidDate || invoice.createdAt)}</td></tr>`).join("") || '<tr><td colspan="5">No subscription invoices yet.</td></tr>';

  document.querySelector("#invoices-table").innerHTML = billing.invoices.map((invoice) => {
    const gymName = invoice.subscription.gym.name;
    const reference = invoice.gatewayPaymentId || invoice.gatewayInvoiceId || "-";
    const refund = invoice.status === "PAID" && reference !== "-" && !invoice.refundRequest
      ? `<button class="danger" data-refund="${escapeHtml(invoice.id)}">Request full refund</button>`
      : escapeHtml(invoice.refundRequest?.status || "-");
    return `<tr><td>${escapeHtml(gymName)}</td><td>${escapeHtml(invoice.subscription.plan.name)}</td><td>${money(invoice.amount)}</td><td>${escapeHtml(invoice.status)}</td><td>${escapeHtml(reference)}</td><td>${refund}</td></tr>`;
  }).join("") || '<tr><td colspan="6">No subscription invoices.</td></tr>';

  document.querySelector("#subscriptions-table").innerHTML = billing.pendingSubscriptions.map((sub) => `<tr><td>${escapeHtml(sub.gym.name)}</td><td>${escapeHtml(sub.plan.name)}</td><td>${escapeHtml(sub.status)}</td><td>${escapeHtml(sub.renue_status)}</td><td>${date(sub.currentPeriodEnd)}</td></tr>`).join("") || '<tr><td colspan="5">No pending subscriptions.</td></tr>';
  document.querySelector("#member-payments-table").innerHTML = billing.memberPayments.map((payment) => `<tr><td>${escapeHtml(payment.gym.name)}</td><td>${escapeHtml(payment.member?.name || "-")}</td><td>${money(payment.amount)}</td><td>${escapeHtml(payment.status)}</td><td>${date(payment.dueDate)}</td></tr>`).join("") || '<tr><td colspan="5">No pending or failed gym payments.</td></tr>';
  document.querySelector("#refunds-table").innerHTML = billing.refunds.map((refund) => `<tr><td>${escapeHtml(refund.invoice.subscription.gym.name)}</td><td>${money(refund.amount)}</td><td>${escapeHtml(refund.reason)}</td><td>${escapeHtml(refund.status)}${refund.errorMessage ? `<small>${escapeHtml(refund.errorMessage)}</small>` : ""}</td><td>${escapeHtml(refund.gatewayRefundId || "-")}</td><td>${date(refund.updatedAt)}</td></tr>`).join("") || '<tr><td colspan="6">No refund requests.</td></tr>';
}

function renderReferrals(data) {
  const summary = data.summary;
  const stats = [
    ["Total referrals", summary.totalReferrals],
    ["In progress", summary.inProgress],
    ["Rewarded", summary.rewarded],
    ["Expired", summary.expired],
    ["Total wallet rewards", formatRupees(summary.rewardsPaidPaise)],
  ];
  document.querySelector("#referral-stats").innerHTML = stats
    .map(([label, value]) => `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`)
    .join("");

  document.querySelector("#referrals-table").innerHTML = data.referrals.map((referral) => {
    const referrer = referral.referrer;
    const referred = referral.referredOwner;
    const rewarded = referral.status === "REWARDED";
    return `<tr>
      <td>${escapeHtml(referral.status)}<small>${escapeHtml(referral.code)}</small></td>
      <td>${escapeHtml(referrer.username)}<small>${escapeHtml(referrer.email || "-")} · ${escapeHtml(referrer.gymName || "No gym")}</small><small>${referrer.successfulReferralCount}/${referrer.referralCount} completed · ${formatRupees(referrer.rewardsEarnedPaise)} earned</small></td>
      <td>${escapeHtml(referred.username)}<small>${escapeHtml(referred.email || "-")} · ${escapeHtml(referred.gymName || "Gym not set up")}</small></td>
      <td>${dateTime(referred.accountCreatedAt)}</td>
      <td>${dateTime(referral.gymSetupAt)}</td>
      <td>${dateTime(referral.planPurchasedAt)}</td>
      <td>${dateTime(referral.expiresAt)}</td>
      <td>${rewarded ? `${formatRupees(referral.rewardAmountPaise)} × 2` : `${formatRupees(referral.rewardAmountPaise)} each`}<small>${rewarded ? `Both credited ${dateTime(referral.completedAt)}` : "Not credited"}</small></td>
    </tr>`;
  }).join("") || '<tr><td colspan="8">No referrals have been entered yet.</td></tr>';

  const pagination = data.pagination;
  referralPage = pagination.page;
  document.querySelector("#referrals-page-label").textContent =
    `Page ${pagination.page} of ${Math.max(1, pagination.totalPages)} · ${pagination.total} referrals`;
  document.querySelector("#referrals-previous").disabled = pagination.page <= 1;
  document.querySelector("#referrals-next").disabled =
    pagination.page >= pagination.totalPages;
  document.querySelector("#referrals-previous").dataset.referralsPage =
    String(pagination.page - 1);
  document.querySelector("#referrals-next").dataset.referralsPage =
    String(pagination.page + 1);
}

function dateTime(value) {
  return value ? new Date(value).toLocaleString() : "-";
}

async function loadReferralAdmin(page = 1) {
  const message = document.querySelector("#referrals-admin-message");
  message.textContent = "Loading referrals…";
  try {
    const response = await api(`/referrals?page=${page}&limit=${referralPageSize}`);
    const data = response?.data ?? response;
    if (!data?.summary || !Array.isArray(data.referrals) || !data.pagination) {
      throw new Error("Referral data was incomplete. Refresh and try again.");
    }
    renderReferrals(data);
    message.textContent = "Referral data updated.";
  } catch (error) {
    if ([401, 403].includes(error.status)) {
      sessionStorage.removeItem(tokenKey);
      showLogin(error.message);
      return;
    }
    message.textContent = `Referral data could not be loaded: ${describeError(error)}`;
  }
}

async function loadDashboard() {
  dashboardMessage.textContent = "Loading…";
  const sectionMessages = {
    overview: document.querySelector("#overview-message"),
    gyms: document.querySelector("#gyms-message"),
    plans: document.querySelector("#plans-message"),
    billing: document.querySelector("#billing-message"),
  };
  Object.values(sectionMessages).forEach((message) => { message.textContent = ""; });
  const results = await Promise.allSettled([
    api("/overview"), api("/gyms"), api("/plans"), api("/billing"),
  ]);
  const authFailure = results.find((result) =>
    result.status === "rejected" && [401, 403].includes(result.reason.status),
  );
  if (authFailure) {
    sessionStorage.removeItem(tokenKey);
    showLogin(authFailure.reason.message);
    return;
  }

  const [overview, gyms, plans, billing] = results;
  const errors = [];
  if (overview.status === "fulfilled") {
    renderStats(overview.value);
  } else {
    document.querySelector("#stats").innerHTML = "";
    sectionMessages.overview.textContent = `Overview data could not be loaded: ${describeError(overview.reason)}`;
    errors.push("overview");
  }
  if (gyms.status === "fulfilled") {
    renderGyms(gyms.value);
  } else {
    document.querySelector("#gyms-table").innerHTML = "";
    sectionMessages.gyms.textContent = `Gym data could not be loaded: ${describeError(gyms.reason)}`;
    errors.push("gyms");
  }
  if (plans.status === "fulfilled") {
    renderPlans(plans.value);
  } else {
    document.querySelector("#plans-table").innerHTML = "";
    sectionMessages.plans.textContent = `Plan data could not be loaded: ${describeError(plans.reason)}`;
    errors.push("plans");
  }
  if (billing.status === "fulfilled") {
    renderBilling(billing.value);
  } else {
    for (const selector of ["#recent-invoices", "#invoices-table", "#subscriptions-table", "#member-payments-table", "#refunds-table"]) {
      document.querySelector(selector).innerHTML = "";
    }
    const message = describeError(billing.reason);
    sectionMessages.overview.textContent = [sectionMessages.overview.textContent, `Recent invoices could not be loaded: ${message}`].filter(Boolean).join(" ");
    sectionMessages.billing.textContent = `Billing data could not be loaded: ${message}`;
    errors.push("billing");
  }
  dashboardMessage.textContent = errors.length
    ? `Some sections could not be loaded (${errors.join(", ")}).`
    : "Updated just now";
}

function formatRupees(paise) {
  return money((paise || 0) / 100);
}

const templateVariableChoices = [
  { value: "member_name", label: "Member's name", example: "Aarav" },
  { value: "gym_name", label: "Gym name", example: "Your Gym" },
  { value: "expiry_date", label: "Membership end date", example: "31 December 2026" },
  { value: "membership_code", label: "Member code", example: "MEM-1042" },
  { value: "birthday_date", label: "Member's birthday", example: "12 January" },
];

function templateBodyInfo(components) {
  const body = Array.isArray(components)
    ? components.find((component) => String(component.type).toUpperCase() === "BODY")
    : null;
  const text = body && typeof body.text === "string" ? body.text : "";
  const indexes = [...new Set([...text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((match) => Number(match[1])))]
    .sort((left, right) => left - right);
  return {
    text,
    indexes,
    valid: indexes.every((index, position) => index === position + 1),
  };
}

function suggestTemplateMappings(templateName, text, indexes) {
  const normalizedName = String(templateName || "").toLowerCase();
  if (normalizedName === "fee_reminder" && indexes.length === 3) {
    return ["member_name", "gym_name", "expiry_date"];
  }
  const reminderShape = /\{\{\s*1\s*\}\}[\s,!.]*.{0,60}\bmembership\b.{0,24}\b(?:at|with)\s+\{\{\s*2\s*\}\}.{0,32}\b(?:expires?|expired|ends?|end date|renew)\b.{0,20}\{\{\s*3\s*\}\}/i;
  if (indexes.length === 3 && reminderShape.test(text)) {
    return ["member_name", "gym_name", "expiry_date"];
  }
  return indexes.map((index) => {
    const token = new RegExp(`\\\\{\\\\{\\\\s*${index}\\\\s*\\\\}\\\\}`);
    const position = text.search(token);
    const before = text.slice(Math.max(0, position - 48), position).toLowerCase();
    const after = text.slice(position + text.match(token)?.[0].length, position + text.match(token)?.[0].length + 48).toLowerCase();
    const context = `${before} ${after}`;
    if (/\b(birthday|birth date|born on)\b/.test(context)) return "birthday_date";
    if (/\b(expir(?:e|es|ed|y)|end date|valid until|renew(?:al| by)?|due date)\b/.test(context)) {
      return "expiry_date";
    }
    if (/\b(member(?:ship)?|card|customer)\s*(?:name|code|id)\b/.test(context)) {
      return /\b(code|id)\b/.test(context) ? "membership_code" : "member_name";
    }
    if (/\b(?:hi|hello|dear|hey)\s*$/.test(before) || (index === 1 && /\b(?:hi|hello|dear|hey)\b/.test(before))) {
      return "member_name";
    }
    if (/\bmembership\s+(?:at|with)\s*$/.test(before) || /\b(?:gym|club|fitness center|studio)\s+name\b/.test(context)) {
      return "gym_name";
    }
    return "";
  });
}

function templateMappingMarkup(info, selectedNames, templateId) {
  if (!info.text || info.indexes.length === 0) {
    return '<p class="note">This message has no numbered blanks in its body.</p>';
  }
  if (!info.valid) {
    return '<p class="mapping-warning">Number the blanks in order: {{1}}, {{2}}, {{3}}. Fix the template text before saving.</p>';
  }
  return info.indexes.map((index, position) => {
    const selected = selectedNames[position] || "";
    const options = templateVariableChoices.map((choice) =>
      `<option value="${choice.value}" ${selected === choice.value ? "selected" : ""}>${escapeHtml(choice.label)}</option>`,
    ).join("");
    return `<label class="template-mapping-item">
      <span>Blank ${index} ({{${index}}})</span>
      <select data-template-variable="${templateId || "form"}" aria-label="What should go in blank ${index}?">
        <option value="">Choose what belongs here</option>${options}
      </select>
    </label>`;
  }).join("");
}

function exampleForTemplateVariable(value) {
  return templateVariableChoices.find((choice) => choice.value === value)?.example || "";
}

function renderTemplateMappingPreview(info, mappingNames, target) {
  if (!info.text) {
    target.textContent = "Your filled message will appear here.";
    return;
  }
  target.textContent = info.text.replace(/\{\{\s*(\d+)\s*\}\}/g, (placeholder, rawIndex) => {
    const example = exampleForTemplateVariable(mappingNames[Number(rawIndex) - 1]);
    return example || `[Choose a value for ${placeholder}]`;
  });
}

function renderWhatsAppAdmin(data) {
  whatsappTemplateCache = data.templates;
  document.querySelector("#whatsapp-settings-form [name=utilityPrice]").value =
    (data.settings.utilityPricePerMessagePaise / 100).toFixed(2);
  document.querySelector("#whatsapp-settings-form [name=marketingPrice]").value =
    (data.settings.marketingPricePerMessagePaise / 100).toFixed(2);
  document.querySelector("#whatsapp-settings-form [name=threshold]").value =
    (data.settings.lowBalanceThresholdPaise / 100).toFixed(2);
  document.querySelector("#whatsapp-provider-status").textContent = data.providerConfigured
    ? `Omni connected. Template operations and sends use ${data.providerSenderPhone} from the backend.`
    : "Omni is not configured on the backend. Add OMNI_API_KEY to the server environment.";
  document.querySelector("#whatsapp-templates-table").innerHTML =
    data.templates.map((template) => {
      const status = template.providerStatus || (template.providerApproved ? "APPROVED" : "LOCAL_ONLY");
      const mappingInfo = templateBodyInfo(template.providerComponents);
      const savedMappings = Array.isArray(template.variableNames) ? template.variableNames : [];
      const mappings = savedMappings.length === mappingInfo.indexes.length
        ? savedMappings
        : suggestTemplateMappings(template.name, mappingInfo.text, mappingInfo.indexes);
      const visibility = template.providerApproved && template.category !== "AUTHENTICATION"
        ? `<button class="secondary" data-template-action="visibility" data-whatsapp-template="${escapeHtml(template.id)}" data-value="${!template.isVisible}">${template.isVisible ? "Hide from owners" : "Show to owners"}</button>`
        : "Available after approval";
      const edit = template.providerTemplateId
        ? `<button class="secondary" data-template-action="edit" data-whatsapp-template="${escapeHtml(template.id)}">Edit</button>`
        : "";
      const remove = template.providerTemplateId
        ? `<button class="secondary" data-template-action="delete" data-whatsapp-template="${escapeHtml(template.id)}">Delete</button>`
        : "";
      return `<tr>
        <td>${escapeHtml(template.name)}<small>${escapeHtml(template.language)}</small>${template.providerRejectionReason ? `<small>${escapeHtml(template.providerRejectionReason)}</small>` : ""}</td>
        <td>${escapeHtml(template.category)}</td>
        <td>${escapeHtml(status)}${template.providerTemplateId ? "" : "<small>Not linked to Omni</small>"}</td>
        <td><div class="template-mapping-list">${templateMappingMarkup(mappingInfo, mappings, escapeHtml(template.id))}</div><button class="secondary" data-template-action="variables" data-whatsapp-template="${escapeHtml(template.id)}">Save these answers</button></td>
        <td>${visibility}</td>
        <td>${edit} ${remove}</td>
      </tr>`;
    }).join("") || '<tr><td colspan="6">No templates yet. Create one here or sync from Omni.</td></tr>';
  document.querySelector("#whatsapp-wallets-table").innerHTML =
    data.wallets.map((wallet) => `<tr>
      <td>${escapeHtml(wallet.gym.name)}<small>${escapeHtml(wallet.gym.id)}</small></td>
      <td>${escapeHtml(wallet.gym.owner.username)}</td>
      <td>${wallet.enabled ? "On" : "Off"}</td>
      <td>${formatRupees(wallet.balancePaise)}</td>
      <td>${wallet.utilityFreeUsed} / ${wallet.utilityFreeAllowance}</td>
      <td>${wallet.utilityFreeRemaining}</td>
      <td>${wallet.utilityFreeGranted}</td>
      <td><input data-free-grant-amount type="number" min="1" max="10000" step="1" value="10" aria-label="Free Utility messages to grant to ${escapeHtml(wallet.gym.name)}"><button class="secondary" type="button" data-free-grant-gym="${escapeHtml(wallet.gymId)}">Grant</button></td>
    </tr>`).join("") || '<tr><td colspan="8">No gyms found.</td></tr>';
  document.querySelector("#whatsapp-gym-select").innerHTML = data.wallets
    .map((wallet) => `<option value="${escapeHtml(wallet.gymId)}">${escapeHtml(wallet.gym.name)} (${escapeHtml(wallet.gymId)})</option>`)
    .join("") || '<option value="">No wallets yet</option>';
}

async function getWhatsAppAdminData() {
  const response = await api("/whatsapp");
  const data = response?.data ?? response;
  if (!data?.settings || !Array.isArray(data.templates) || !Array.isArray(data.wallets)) {
    throw new Error("WhatsApp admin data was incomplete. Refresh and try again.");
  }
  return data;
}

async function loadWhatsAppAdmin() {
  const message = document.querySelector("#whatsapp-admin-message");
  message.textContent = "Loading WhatsApp settings…";
  try {
    renderWhatsAppAdmin(await getWhatsAppAdminData());
    message.textContent = "WhatsApp admin settings updated.";
  } catch (error) {
    message.textContent = error.message;
  }
}

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  loginMessage.textContent = "Signing in…";
  const form = new FormData(event.currentTarget);
  try {
    const response = await fetch("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: form.get("username"), password: form.get("password") }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.success) throw new Error(payload.message || "Sign in failed");
    sessionStorage.setItem(tokenKey, payload.data.tokens.authToken);
    showDashboard();
    await loadDashboard();
    await loadWhatsAppAdmin();
  } catch (error) {
    loginMessage.textContent = error.message;
  }
});

logoutButton.addEventListener("click", () => {
  sessionStorage.removeItem(tokenKey);
  showLogin();
});
document.querySelector("#refresh").addEventListener("click", async () => {
  await loadDashboard();
  if (document.querySelector("#view-referrals").classList.contains("active")) {
    await loadReferralAdmin(referralPage);
  }
});

document.querySelector("#gyms-search").addEventListener("input", () => {
  renderGyms(gymsCache);
});

document.querySelectorAll(".tab").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".tab, .view").forEach((element) => element.classList.remove("active"));
  button.classList.add("active");
  document.querySelector(`#view-${button.dataset.tab}`).classList.add("active");
  if (button.dataset.tab === "referrals") loadReferralAdmin(1);
}));

document.querySelector("#whatsapp-settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    await api("/whatsapp/settings", {
      method: "PUT",
      body: JSON.stringify({
        utilityPricePerMessagePaise: Math.round(Number(form.get("utilityPrice")) * 100),
        marketingPricePerMessagePaise: Math.round(Number(form.get("marketingPrice")) * 100),
        lowBalanceThresholdPaise: Math.round(Number(form.get("threshold")) * 100),
      }),
    });
    await loadWhatsAppAdmin();
  } catch (error) {
    document.querySelector("#whatsapp-admin-message").textContent = error.message;
  }
});

const whatsappTemplateForm = document.querySelector("#whatsapp-template-form");
const whatsappTemplateSubmit = whatsappTemplateForm.querySelector('button[type="submit"]');
const whatsappTemplateCancelEdit = document.querySelector("#whatsapp-template-cancel-edit");
const whatsappTemplateMappings = document.querySelector("#whatsapp-template-mappings");
const whatsappTemplateMappingPreview = document.querySelector("#whatsapp-template-preview");

function refreshTemplateMappingForm(preferredNames, useSuggestions = false) {
  const mappingSelects = [...whatsappTemplateMappings.querySelectorAll("[data-template-variable]")];
  const currentNames = mappingSelects.map((select) => select.value);
  let components;
  try {
    components = JSON.parse(String(whatsappTemplateForm.elements.components.value || "[]"));
    if (!Array.isArray(components)) throw new Error("Components must be a JSON array.");
  } catch {
    whatsappTemplateMappings.innerHTML =
      '<p class="mapping-warning">Enter valid template components JSON to set up the blanks.</p>';
    whatsappTemplateMappingPreview.textContent = "Your filled message will appear here.";
    whatsappTemplateForm.elements.variables.value = "";
    return;
  }
  const info = templateBodyInfo(components);
  const names = useSuggestions
    ? suggestTemplateMappings(whatsappTemplateForm.elements.name.value, info.text, info.indexes)
    : (preferredNames || currentNames).length === info.indexes.length
      ? (preferredNames || currentNames)
      : suggestTemplateMappings(whatsappTemplateForm.elements.name.value, info.text, info.indexes);
  whatsappTemplateMappings.innerHTML = templateMappingMarkup(info, names, "form");
  const selectedNames = [...whatsappTemplateMappings.querySelectorAll("[data-template-variable]")]
    .map((select) => select.value);
  whatsappTemplateForm.elements.variables.value = selectedNames.join(",");
  renderTemplateMappingPreview(info, selectedNames, whatsappTemplateMappingPreview);
}

function resetWhatsAppTemplateEditor() {
  whatsappTemplateForm.reset();
  whatsappTemplateForm.elements.templateId.value = "";
  whatsappTemplateForm.elements.name.disabled = false;
  whatsappTemplateForm.elements.language.disabled = false;
  whatsappTemplateSubmit.textContent = "Create template in Omni";
  whatsappTemplateCancelEdit.classList.add("hidden");
  refreshTemplateMappingForm(null, true);
}

whatsappTemplateForm.elements.components.addEventListener("input", () => {
  refreshTemplateMappingForm();
});
whatsappTemplateForm.elements.name.addEventListener("input", () => {
  refreshTemplateMappingForm(null, true);
});
whatsappTemplateMappings.addEventListener("change", () => {
  refreshTemplateMappingForm();
});
document.querySelector("#whatsapp-template-suggest-mappings").addEventListener("click", () => {
  refreshTemplateMappingForm(null, true);
});
refreshTemplateMappingForm(null, true);

document.querySelector("#whatsapp-template-sync").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  document.querySelector("#whatsapp-admin-message").textContent = "Syncing template status from Omni…";
  try {
    const response = await api("/whatsapp/templates/sync", { method: "POST", body: "{}" });
    await loadWhatsAppAdmin();
    document.querySelector("#whatsapp-admin-message").textContent =
      `Synced ${response.data.synced} template(s) from Omni for ${response.data.configId}.`;
  } catch (error) {
    document.querySelector("#whatsapp-admin-message").textContent = describeError(error);
  } finally {
    button.disabled = false;
  }
});

whatsappTemplateCancelEdit.addEventListener("click", resetWhatsAppTemplateEditor);

whatsappTemplateForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(whatsappTemplateForm);
  const templateId = String(form.get("templateId") || "");
  whatsappTemplateSubmit.disabled = true;
  document.querySelector("#whatsapp-admin-message").textContent = "";
  try {
    const components = JSON.parse(String(form.get("components") || "[]"));
    if (!Array.isArray(components) || components.length === 0) {
      throw new Error("Components JSON must be a non-empty array.");
    }
    const mappingInfo = templateBodyInfo(components);
    if (!mappingInfo.valid) {
      throw new Error("Number the message blanks in order: {{1}}, {{2}}, {{3}}, and so on.");
    }
    const variableNames = [...whatsappTemplateMappings.querySelectorAll("[data-template-variable]")]
      .map((select) => select.value);
    if (variableNames.length !== mappingInfo.indexes.length || variableNames.some((name) => !name)) {
      throw new Error("Choose what belongs in every numbered blank before saving the template.");
    }
    const payload = {
      category: form.get("category"),
      components,
      previewText: String(form.get("preview") || ""),
      variableNames,
    };
    if (templateId) {
      await api(`/whatsapp/templates/${encodeURIComponent(templateId)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      document.querySelector("#whatsapp-admin-message").textContent =
        "Template updated in Omni and resubmitted for approval. Sync after WhatsApp reviews it.";
    } else {
      const createFingerprint = JSON.stringify({
        ...payload,
        name: form.get("name"),
        language: form.get("language"),
      });
      if (whatsappTemplateForm.dataset.createFingerprint !== createFingerprint) {
        whatsappTemplateForm.dataset.idempotencyKey = crypto.randomUUID();
        whatsappTemplateForm.dataset.createFingerprint = createFingerprint;
      }
      await api("/whatsapp/templates", {
        method: "POST",
        headers: { "Idempotency-Key": whatsappTemplateForm.dataset.idempotencyKey },
        body: JSON.stringify({
          ...payload,
          name: form.get("name"),
          language: form.get("language"),
        }),
      });
      delete whatsappTemplateForm.dataset.idempotencyKey;
      delete whatsappTemplateForm.dataset.createFingerprint;
      document.querySelector("#whatsapp-admin-message").textContent =
        "Template submitted to WhatsApp for approval. It will become selectable after approval and sync.";
    }
    resetWhatsAppTemplateEditor();
    await loadWhatsAppAdmin();
  } catch (error) {
    document.querySelector("#whatsapp-admin-message").textContent = describeError(error);
  } finally {
    whatsappTemplateSubmit.disabled = false;
  }
});

document.querySelector("#whatsapp-credit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const creditForm = event.currentTarget;
  const submitButton = creditForm.querySelector('button[type="submit"]');
  const form = new FormData(creditForm);
  const gymId = String(form.get("gymId"));
  submitButton.disabled = true;
  try {
    await api(`/whatsapp/wallets/${encodeURIComponent(gymId)}/credit`, {
      method: "POST",
      body: JSON.stringify({
        amountPaise: Math.round(Number(form.get("amount")) * 100),
        note: form.get("note"),
      }),
    });
    creditForm.reset();
    await loadWhatsAppAdmin();
  } catch (error) {
    document.querySelector("#whatsapp-admin-message").textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#whatsapp-wallets-table").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-free-grant-gym]");
  if (!button) return;
  const amount = Number(button.closest("tr").querySelector("[data-free-grant-amount]").value);
  if (!Number.isInteger(amount) || amount < 1 || amount > 10_000) {
    document.querySelector("#whatsapp-admin-message").textContent =
      "Grant between 1 and 10,000 free Utility messages at a time.";
    return;
  }
  const gymId = button.dataset.freeGrantGym;
  if (!confirm(`Grant ${amount} extra free Utility messages to this gym?`)) return;
  button.disabled = true;
  try {
    await api(`/whatsapp/wallets/${encodeURIComponent(gymId)}/free-messages`, {
      method: "POST",
      body: JSON.stringify({ amount }),
    });
    document.querySelector("#whatsapp-admin-message").textContent =
      `Granted ${amount} extra free Utility messages to the gym.`;
    await loadWhatsAppAdmin();
  } catch (error) {
    document.querySelector("#whatsapp-admin-message").textContent = describeError(error);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#whatsapp-templates-table").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-whatsapp-template]");
  if (!button) return;
  try {
    const template = whatsappTemplateCache.find((item) => item.id === button.dataset.whatsappTemplate);
    if (!template) throw new Error("Template no longer exists. Refresh and try again.");
    const action = button.dataset.templateAction;
    if (action === "edit") {
      whatsappTemplateForm.elements.templateId.value = template.id;
      whatsappTemplateForm.elements.name.value = template.name;
      whatsappTemplateForm.elements.name.disabled = true;
      whatsappTemplateForm.elements.language.value = template.language;
      whatsappTemplateForm.elements.language.disabled = true;
      whatsappTemplateForm.elements.category.value = template.category;
      whatsappTemplateForm.elements.components.value =
        JSON.stringify(template.providerComponents || [], null, 2);
      whatsappTemplateForm.elements.preview.value = template.previewText || "";
      refreshTemplateMappingForm(
        Array.isArray(template.variableNames) ? template.variableNames : [],
      );
      whatsappTemplateSubmit.textContent = "Update template on Omni";
      whatsappTemplateCancelEdit.classList.remove("hidden");
      whatsappTemplateForm.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (action === "delete") {
      if (!confirm(`Delete "${template.name}" from WhatsApp? This cannot be undone.`)) return;
      await api(`/whatsapp/templates/${encodeURIComponent(template.id)}`, { method: "DELETE" });
      document.querySelector("#whatsapp-admin-message").textContent =
        "Template deleted from Omni and hidden from owners.";
    } else if (action === "variables") {
      const row = button.closest("tr");
      const mappingInfo = templateBodyInfo(template.providerComponents);
      const variableNames = [...row.querySelectorAll("[data-template-variable]")]
        .map((select) => select.value);
      if (!mappingInfo.valid) {
        throw new Error("Number the message blanks in order: {{1}}, {{2}}, {{3}}, and so on.");
      }
      if (variableNames.length !== mappingInfo.indexes.length || variableNames.some((name) => !name)) {
        throw new Error("Choose what belongs in every numbered blank before saving.");
      }
      await api(`/whatsapp/templates/${encodeURIComponent(template.id)}`, {
        method: "PUT",
        body: JSON.stringify({ variableNames }),
      });
      document.querySelector("#whatsapp-admin-message").textContent =
        "Variable mapping saved for Synapse message personalization.";
    } else if (action === "visibility") {
      await api(`/whatsapp/templates/${encodeURIComponent(template.id)}`, {
        method: "PUT",
        body: JSON.stringify({ isVisible: button.dataset.value === "true" }),
      });
    }
    await loadWhatsAppAdmin();
  } catch (error) {
    document.querySelector("#whatsapp-admin-message").textContent = describeError(error);
  }
});

document.querySelector("#plan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    await api("/plans", { method: "POST", body: JSON.stringify({
      name: form.get("name"), price: Number(form.get("price")), billingCycle: form.get("billingCycle"), interval: Number(form.get("interval")),
    }) });
    event.currentTarget.reset();
    await loadDashboard();
  } catch (error) { dashboardMessage.textContent = error.message; }
});

dashboard.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.referralsPage) {
    await loadReferralAdmin(Number(button.dataset.referralsPage));
    return;
  }
  try {
    if (button.dataset.gymStatus) {
      const suspended = button.dataset.suspended === "true";
      if (!confirm(`${suspended ? "Suspend" : "Restore access for"} this gym?`)) return;
      await api(`/gyms/${encodeURIComponent(button.dataset.gymStatus)}/status`, { method: "PATCH", body: JSON.stringify({ suspended }) });
    } else if (button.dataset.trial) {
      const days = Number(prompt("Add how many trial days?", "7"));
      if (!Number.isInteger(days) || days < 1 || days > 365) return;
      await api(`/gyms/${encodeURIComponent(button.dataset.trial)}/extend-trial`, { method: "POST", body: JSON.stringify({ days }) });
    } else if (button.dataset.plan) {
      await api(`/plans/${encodeURIComponent(button.dataset.plan)}`, { method: "PATCH", body: JSON.stringify({ isActive: button.dataset.active === "true" }) });
    } else if (button.dataset.refund) {
      const reason = prompt("Reason for full refund:");
      if (!reason) return;
      if (!confirm("Initiate a full Razorpay refund for this subscription invoice?")) return;
      await api("/refunds", { method: "POST", body: JSON.stringify({ invoiceId: button.dataset.refund, reason }) });
    } else return;
    await loadDashboard();
  } catch (error) { dashboardMessage.textContent = error.message; }
});

if (sessionStorage.getItem(tokenKey)) {
  showDashboard();
  loadDashboard();
  loadWhatsAppAdmin();
}