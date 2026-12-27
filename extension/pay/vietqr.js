const loadingCard = document.getElementById("loadingCard");
const errorCard = document.getElementById("errorCard");
const errorText = document.getElementById("errorText");
const retryBtn = document.getElementById("retryBtn");

const payCard = document.getElementById("payCard");
const qrImage = document.getElementById("qrImage");
const statusPill = document.getElementById("statusPill");
const statusText = document.getElementById("statusText");
const countdownText = document.getElementById("countdownText");
const bankCodeVal = document.getElementById("bankCodeVal");
const bankOwnerVal = document.getElementById("bankOwnerVal");
const bankAccountVal = document.getElementById("bankAccountVal");
const amountVal = document.getElementById("amountVal");
const orderCodeVal = document.getElementById("orderCodeVal");
const checkNowBtn = document.getElementById("checkNowBtn");
const newOrderBtn = document.getElementById("newOrderBtn");

const successCard = document.getElementById("successCard");
const issuedKeyVal = document.getElementById("issuedKeyVal");
const copyKeyBtn = document.getElementById("copyKeyBtn");
const activateNote = document.getElementById("activateNote");

let currentOrder = null;
let pollTimer = null;
let countdownTimer = null;
let checking = false;

function sendMsg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false, error: "Không nhận được phản hồi." });
    });
  });
}

function formatVnd(amount) {
  return `${Number(amount || 0).toLocaleString("vi-VN")} đ`;
}

function stopTimers() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function showOnly(card) {
  loadingCard.classList.toggle("hidden", card !== loadingCard);
  errorCard.classList.toggle("hidden", card !== errorCard);
  payCard.classList.toggle("hidden", card !== payCard);
  successCard.classList.toggle("hidden", card !== successCard);
}

function updateCountdown() {
  if (!currentOrder || !currentOrder.expiresAt) return;
  const leftMs = Math.max(0, Number(currentOrder.expiresAt) - Date.now());
  const totalSec = Math.floor(leftMs / 1000);
  const mins = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const secs = String(totalSec % 60).padStart(2, "0");
  countdownText.textContent = `${mins}:${secs}`;

  if (leftMs <= 0) {
    stopTimers();
    statusPill.classList.add("expired");
    statusText.textContent = "Đã hết thời gian đếm ngược. Nếu bạn vừa chuyển khoản, bấm Kiểm tra ngay hoặc tạo mã mới.";
  }
}

async function handlePaidOrder(licenseKey) {
  stopTimers();
  issuedKeyVal.textContent = licenseKey;
  showOnly(successCard);
  activateNote.textContent = "Đang tự động kích hoạt bản quyền trên trình duyệt...";

  const act = await sendMsg({ type: "SUBVIDEO_ACTIVATE_PRO", licenseKey });
  if (act.ok) {
    activateNote.textContent = "✓ Đã tự động kích hoạt SubVideo Pro thành công! Bạn có thể đóng trang này và dùng ngay.";
  } else {
    activateNote.textContent =
      act.error || "Hãy chép mã bản quyền ở trên và dán vào ô Kích hoạt trong Popup SubVideo.";
  }
}

async function pollOrderOnce(manual = false) {
  if (!currentOrder || !currentOrder.orderCode || checking) return;
  checking = true;
  if (manual) {
    checkNowBtn.disabled = true;
    statusText.textContent = "Đang kiểm tra giao dịch ngân hàng...";
  }

  try {
    const res = await sendMsg({
      type: "SUBVIDEO_CHECK_VIETQR_ORDER",
      orderCode: currentOrder.orderCode,
    });
    if (res.ok && res.status === "paid" && res.licenseKey) {
      await handlePaidOrder(res.licenseKey);
      return;
    }
    if (res.ok && res.status === "expired") {
      stopTimers();
      statusPill.classList.add("expired");
      statusText.textContent = manual
        ? "Chưa ghi nhận giao dịch cho mã này (đã quá 15 phút). Nếu vừa chuyển, đợi vài giây rồi bấm Kiểm tra ngay lại, hoặc bấm Tạo mã mới."
        : "Đã hết thời gian đếm ngược. Nếu bạn vừa chuyển khoản, bấm Kiểm tra ngay hoặc tạo mã mới.";
      return;
    }
    if (manual) {
      statusText.textContent = res.ok
        ? "Chưa thấy giao dịch vào — hệ thống vẫn đang tự kiểm tra mỗi 3 giây..."
        : res.error || "Không kiểm tra được đơn hàng. Vui lòng thử lại.";
    }
  } finally {
    checking = false;
    checkNowBtn.disabled = false;
  }
}

async function createOrder() {
  stopTimers();
  currentOrder = null;
  statusPill.classList.remove("expired");
  showOnly(loadingCard);

  const res = await sendMsg({ type: "SUBVIDEO_CREATE_VIETQR_ORDER" });
  if (!res.ok || !res.orderCode) {
    errorText.textContent = res.error || "Không tạo được mã thanh toán VietQR.";
    showOnly(errorCard);
    return;
  }

  currentOrder = res;
  qrImage.src = res.qrUrl;
  bankCodeVal.textContent = res.bankCode || "—";
  bankOwnerVal.textContent = res.bankOwner || "—";
  bankAccountVal.textContent = res.bankAccount || "—";
  amountVal.textContent = formatVnd(res.amount);
  orderCodeVal.textContent = res.orderCode;
  statusText.textContent = "Đang chờ chuyển khoản tự động...";
  showOnly(payCard);

  updateCountdown();
  countdownTimer = setInterval(updateCountdown, 1000);
  pollTimer = setInterval(() => void pollOrderOnce(false), 3000);
}

document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const target = btn.dataset.copy;
    let val = "";
    if (target === "amountRaw") {
      val = currentOrder ? String(currentOrder.amount || "") : "";
    } else {
      const el = document.getElementById(target);
      val = el ? el.textContent.trim() : "";
    }
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      const old = btn.textContent;
      btn.textContent = "Đã chép";
      setTimeout(() => {
        btn.textContent = old;
      }, 1400);
    } catch (_e) {}
  });
});

copyKeyBtn.addEventListener("click", async () => {
  const val = issuedKeyVal.textContent.trim();
  if (!val) return;
  try {
    await navigator.clipboard.writeText(val);
    copyKeyBtn.textContent = "Đã chép";
    setTimeout(() => {
      copyKeyBtn.textContent = "Chép mã";
    }, 1500);
  } catch (_e) {}
});

checkNowBtn.addEventListener("click", () => void pollOrderOnce(true));
newOrderBtn.addEventListener("click", () => void createOrder());
retryBtn.addEventListener("click", () => void createOrder());

void createOrder();
