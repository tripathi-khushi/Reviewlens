const $ = (id) => document.getElementById(id);
let dashboardData = null;
let processingTimer = null;
let processingStartedAt = 0;

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("show");
  setTimeout(() => node.classList.remove("show"), 2600);
}

function showAnalysisNotice(title, detail, failed) {
  const notice = $("analysisNotice");
  $("analysisNoticeTitle").textContent = title;
  $("analysisNoticeDetail").textContent = detail;
  notice.classList.toggle("error", failed);
  notice.classList.toggle("success", !failed);
  notice.removeAttribute("hidden");
}

function setProcessing(active) {
  const overlay = $("processingOverlay");
  const controls = [$("uploadButton"), $("sampleButton"), $("csvFile")];
  controls.forEach(control => { control.disabled = active; });

  if (!active) {
    overlay.setAttribute("hidden", "");
    clearInterval(processingTimer);
    processingTimer = null;
    if ($("emptyState").hidden && $("dashboard").hidden) {
      if (dashboardData) $("dashboard").removeAttribute("hidden");
      else $("emptyState").removeAttribute("hidden");
    }
    return;
  }

  $("emptyState").setAttribute("hidden", "");
  $("dashboard").setAttribute("hidden", "");
  processingStartedAt = Date.now();
  $("processingElapsed").textContent = "0 seconds elapsed";
  $("processingMessage").textContent =
    "Validating your CSV and analyzing reviews in batches. This may take a little while.";
  overlay.removeAttribute("hidden");
  processingTimer = setInterval(() => {
    const seconds = Math.floor((Date.now() - processingStartedAt) / 1000);
    $("processingElapsed").textContent = `${seconds} second${seconds === 1 ? "" : "s"} elapsed`;
  }, 1000);
}

async function responseJson(response, failureMessage) {
  try {
    return await response.json();
  } catch {
    throw new Error(`${failureMessage} (HTTP ${response.status})`);
  }
}

async function analyze(csvInput) {
  setProcessing(true);
  $("analysisNotice").setAttribute("hidden", "");
  try {
    const csv = await csvInput;
    $("processingMessage").textContent =
      "Your reviews are being analyzed. Please keep this page open.";
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csv }),
    });
    const data = await responseJson(response, "The server returned an unreadable response");
    if (!response.ok) throw new Error(data.error || "Analysis failed");
    if (!data || !data.summary || !Array.isArray(data.reviews)) {
      throw new Error("The server returned an incomplete analysis result.");
    }
    dashboardData = data;
    render(data);
    const failed = data.summary.failed;
    toast(failed ? `${failed} review${failed === 1 ? "" : "s"} failed` : "Analysis complete");
  } catch (error) {
    const message = error instanceof TypeError
      ? "Could not reach the ReviewLens server. Check your connection and try again."
      : error instanceof Error ? error.message : "An unexpected error occurred.";
    showAnalysisNotice("Analysis could not be completed", message, true);
    toast(message);
  } finally {
    setProcessing(false);
  }
}

function percent(value, total) {
  return total ? Math.round(value * 100 / total) + "%" : "0%";
}

function render(data) {
  $("emptyState").setAttribute("hidden", "");
  $("dashboard").removeAttribute("hidden");
  const s = data.summary;
  const failures = data.failure_reasons || [];
  if (s.failed) {
    const details = failures.map(item =>
      `${item.count} review${item.count === 1 ? "" : "s"}: ${item.message}`
    ).join(" ");
    const allFailed = s.total === 0;
    showAnalysisNotice(
      allFailed
        ? `Analysis failed for all ${s.failed} reviews`
        : `Analysis completed with ${s.failed} failed review${s.failed === 1 ? "" : "s"}`,
      details || "Some reviews could not be analyzed. Check Gemini configuration and provider access.",
      true
    );
  } else {
    showAnalysisNotice(
      "Analysis complete",
      `${s.total} review${s.total === 1 ? "" : "s"} analyzed successfully.`,
      false
    );
  }
  $("totalMetric").textContent = s.total;
  $("failedMetric").textContent = s.failed ? s.failed + " failed" : "all successful";
  $("positiveMetric").textContent = percent(s.positive, s.total);
  $("neutralMetric").textContent = percent(s.neutral, s.total);
  $("negativeMetric").textContent = percent(s.negative, s.total);
  $("replyMetric").textContent = s.needs_reply;
  $("aiCalls").textContent = data.stats.ai_calls;
  $("processTime").textContent = data.stats.processing_ms + " ms";
  $("agreement").textContent = s.agreement == null ? "—" : s.agreement + "%";
  $("emptySkipped").textContent = data.cleaning.skipped_empty;
  $("duplicatesRemoved").textContent = data.cleaning.duplicates_removed;

  $("complaints").innerHTML = data.complaints.map(item =>
    `<div class="insight"><span>${item.label}</span><span class="count">${item.count}</span></div>`
  ).join("") || '<p class="muted">No complaints found</p>';
  $("praises").innerHTML = data.praises.map(item =>
    `<div class="insight"><span>${item.label}</span><span class="count">${item.count}</span></div>`
  ).join("") || '<p class="muted">No praises found</p>';

  const products = [...new Set(data.reviews.map(r => r.product))].sort();
  $("productFilter").innerHTML = '<option value="">All products</option>' +
    products.map(product => `<option value="${escapeHtml(product)}">${escapeHtml(product)}</option>`).join("");
  const topics = [...new Set(data.reviews.flatMap(r => r.topics))].sort();
  $("topicFilter").innerHTML = '<option value="">All topics</option>' +
    topics.map(topic => `<option value="${topic}">${topic}</option>`).join("");
  renderRows();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])
  );
}

function ratingBucket(rating) {
  if (rating === 1 || rating === 2) return "negative";
  if (rating === 4 || rating === 5) return "positive";
  return "neutral";
}

function renderRows() {
  if (!dashboardData) return;
  const product = $("productFilter").value;
  const sentiment = $("sentimentFilter").value;
  const topic = $("topicFilter").value;
  const filtered = dashboardData.reviews.filter(review =>
    (!product || review.product === product) &&
    (!sentiment || review.sentiment === sentiment) &&
    (!topic || review.topics.includes(topic))
  );
  $("reviewRows").innerHTML = filtered.map(review => {
    const mismatch = review.rating && review.sentiment && ratingBucket(review.rating) !== review.sentiment;
    const rating = review.rating == null ? "Unknown" : "★".repeat(review.rating);
    const reply = review.needs_reply
      ? `<button class="reply-button" data-review="${escapeHtml(review.review_text)}" data-product="${escapeHtml(review.product)}">Generate reply</button><span class="reply-target"></span>`
      : "<span>—</span>";
    const failed = "analysis_failed" in review.analysis;
    return `<tr>
      <td><strong>${escapeHtml(review.review_id)}</strong><br><small>${escapeHtml(review.date)}</small></td>
      <td>${escapeHtml(review.product)}</td>
      <td>${rating}${mismatch ? '<span class="mismatch" title="Rating disagrees with sentiment">Mismatch</span>' : ""}</td>
      <td><span class="sentiment ${failed ? "neutral" : review.sentiment || "neutral"}">${failed ? "failed" : (review.sentiment || "—")}</span></td>
      <td>${review.topics.map(item => `<span class="topic">${item}</span>`).join("")}</td>
      <td>${escapeHtml(review.summary)}</td>
      <td>${reply}</td>
    </tr>`;
  }).join("");

  document.querySelectorAll(".reply-button").forEach(button => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "Generating...";
      const response = await fetch("/api/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ review_text: button.dataset.review, product: button.dataset.product }),
      });
      const data = await response.json();
      button.nextElementSibling.innerHTML = `<span class="reply-text">${escapeHtml(data.reply)}</span>`;
      button.remove();
    });
  });
}

$("uploadButton").addEventListener("click", () => $("csvFile").click());
$("csvFile").addEventListener("change", async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) analyze(file.text());
});
$("sampleButton").addEventListener("click", () => analyze((async () => {
  const response = await fetch("/api/sample");
  const data = await responseJson(response, "Could not read the sample data response");
  if (!response.ok) throw new Error(data.error || "Could not load sample data");
  return data.csv;
})()));
$("emptySampleButton").addEventListener("click", () => $("sampleButton").click());
function showHero() {
  $("dashboard").setAttribute("hidden", "");
  $("emptyState").removeAttribute("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function showSection(target) {
  if (!dashboardData) {
    $("sampleButton").click();
    return;
  }
  $("emptyState").setAttribute("hidden", "");
  $("dashboard").removeAttribute("hidden");
  requestAnimationFrame(() => {
    const section = $(target);
    if (section) section.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
$("backHomeButton").addEventListener("click", showHero);
$("homeNavButton").addEventListener("click", showHero);
$("brandHomeButton").addEventListener("click", showHero);
document.querySelectorAll(".section-nav").forEach(button =>
  button.addEventListener("click", () => showSection(button.dataset.target))
);
["productFilter", "sentimentFilter", "topicFilter"].forEach(id =>
  $(id).addEventListener("change", renderRows)
);
